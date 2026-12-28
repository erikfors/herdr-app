package app.herdr.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.text.format.DateUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.LinearLayout.LayoutParams;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

import javax.net.ssl.SSLException;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

public final class MainActivity extends Activity {
    private static final int INK = 0xff142632, MUTED = 0xff556975, ACCENT = 0xff006e83,
            ERROR = 0xffaa273f, WALL = 0xffe4eef0, BAR = 0xfff9fbfc, WHITE = 0xffffffff;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private FrameLayout root;
    private SharedPreferences drafts;
    private Api api;
    private Page page;
    private boolean resumed;
    private OnBackInvokedCallback back;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(BAR);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                var edges = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                int light = android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                v.getWindowInsetsController().setSystemBarsAppearance(light, light);
                return insets;
            });
        }
        setContentView(root);
        drafts = getSharedPreferences("drafts", MODE_PRIVATE);
        api = Api.load(this);
        if (api == null && !BuildConfig.PC_ORIGIN.isEmpty()) {
            Alerts.stop(this);
            Api.clear(this);
        }
        if (state == null) open(getIntent().getStringExtra("chat"), getIntent().getLongExtra("turn", 0));
        else open(state.getString("chat"), state.getLong("turn"));
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String id = intent.getStringExtra("chat");
        if (id != null) open(id, intent.getLongExtra("turn", 0));
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (page instanceof Chat chat) {
            out.putString("chat", chat.id);
            out.putLong("turn", chat.pendingTurn);
        }
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        Alerts.resume(this);
        if (page instanceof Chats chats) chats.syncAlerts();
        poll.run();
    }

    @Override protected void onPause() {
        resumed = false;
        ui.removeCallbacks(poll);
        if (page instanceof Chat chat) chat.saveDraft();
        super.onPause();
    }

    @Override protected void onDestroy() {
        worker.shutdownNow();
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        if (page instanceof Chat) open(null);
        else super.onBackPressed();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        Alerts.onPermissionResult(this, requestCode, results);
        if (page instanceof Chats chats) chats.syncAlerts();
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (page != null) page.refresh(false);
            ui.postDelayed(this, 3000);
        }
    };

    private void open(String id) {
        open(id, 0);
    }

    private void open(String id, long turn) {
        if (page instanceof Chat chat) chat.saveDraft();
        if (root.isAttachedToWindow()) {
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(root.getWindowToken(), 0);
        }
        root.removeAllViews();
        page = api == null ? null : id != null && id.matches("[a-zA-Z0-9_-]{1,80}") ? new Chat(id, turn) : new Chats();
        if (Build.VERSION.SDK_INT >= 33) {
            var dispatcher = getOnBackInvokedDispatcher();
            if (back != null) dispatcher.unregisterOnBackInvokedCallback(back);
            back = page instanceof Chat ? () -> open(null) : null;
            if (back != null) dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back);
        }
        if (page == null) pairing();
        else {
            root.addView(page.body);
            if (resumed) page.refresh(false);
        }
    }

    private void disconnect() {
        Alerts.stop(this);
        Api.clear(this);
        api = null;
        open(null);
        drafts.edit().clear().apply();
    }

    private interface Request<T> {
        T run(Api session) throws IOException, JSONException;
    }

    private <T> void request(Request<T> task, Consumer<T> success, Consumer<String> failure) {
        Api session = api;
        Page origin = page;
        worker.execute(() -> {
            try {
                T result = task.run(session);
                ui.post(() -> {
                    if (!isDestroyed() && session == api && origin == page) success.accept(result);
                });
            } catch (IOException | JSONException error) {
                ui.post(() -> {
                    if (isDestroyed() || session != api) return;
                    if (session != null && error instanceof Api.Expired) {
                        disconnect();
                        Toast.makeText(this, "Pairing expired. Pair this device again.", Toast.LENGTH_LONG).show();
                    } else if (origin == page) {
                        failure.accept(explain(error));
                    }
                });
            }
        });
    }

    private String explain(Exception error) {
        if (error instanceof SSLException) return "Could not verify the server's secure connection.";
        if (error instanceof SocketTimeoutException) return "Herdr took too long to respond.";
        if (error instanceof UnknownHostException || error instanceof SocketException) {
            return "Could not reach Herdr. Check the server address and your connection.";
        }
        return error instanceof IOException && error.getMessage() != null
                ? error.getMessage() : "Could not read the response from Herdr.";
    }

    private void pairing() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout form = column();
        form.setGravity(Gravity.CENTER);
        pad(form, 28, 28);
        ImageView icon = new ImageView(this);
        icon.setImageResource(getApplicationInfo().icon);
        form.addView(icon, dp(72), dp(72));
        TextView title = text("Pair with Herdr", 28, INK, true);
        pad(title, 0, 16);
        form.addView(title);
        boolean pc = !BuildConfig.PC_ORIGIN.isEmpty();
        TextView help = text(pc ? "Connect Tailscale and enter the one-time code from your PC."
                : "Enter your server address and the one-time code from your computer.", 16, MUTED, false);
        help.setGravity(Gravity.CENTER);
        form.addView(help);
        EditText address = field("Server address", InputType.TYPE_TEXT_VARIATION_URI);
        if (pc) {
            address.setText(BuildConfig.PC_ORIGIN);
            address.setEnabled(false);
        }
        EditText code = field("Pairing code", InputType.TYPE_TEXT_VARIATION_PASSWORD);
        code.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        code.setImeOptions(EditorInfo.IME_ACTION_DONE);
        form.addView(address, spaced(20));
        form.addView(code, spaced(12));
        TextView error = text("", 15, ERROR, false);
        Button pair = button(getString(R.string.pair_device), true);
        pair.setOnClickListener(v -> {
            String host = address.getText().toString().trim();
            String secret = code.getText().toString().trim();
            if (host.isEmpty() || secret.isEmpty()) {
                error.setText(R.string.missing_pairing);
                return;
            }
            pair.setEnabled(false);
            pair.setText(R.string.pairing);
            error.setText("");
            request(unused -> Api.pair(host, secret), paired -> {
                paired.save(this);
                api = paired;
                open(null);
            }, problem -> {
                pair.setText(R.string.pair_device);
                pair.setEnabled(true);
                error.setText(problem);
            });
        });
        code.setOnEditorActionListener((v, action, event) -> action == EditorInfo.IME_ACTION_DONE
                && pair.isEnabled() && pair.performClick());
        form.addView(pair, spaced(16));
        form.addView(error, spaced(12));
        scroll.addView(form);
        root.addView(scroll);
    }

    private abstract class Page {
        final String path;
        final LinearLayout body = column(), header = row(), items = column();
        final ScrollView scroll = new ScrollView(MainActivity.this);
        final TextView notice = text("Loading…", 14, MUTED, false);
        boolean loading;
        String snapshot;

        Page(String path) {
            this.path = path;
            pad(header, 10, 8);
            body.addView(header);
            pad(notice, 12, 6);
            notice.setGravity(Gravity.CENTER);
            body.addView(notice);
            scroll.addView(items);
            body.addView(scroll, new LayoutParams(MATCH_PARENT, 0, 1));
        }

        void refresh(boolean older) {
            if (loading || !resumed) return;
            loading = true;
            String url = older && this instanceof Chat chat ? path + "?before=" + chat.turns.firstKey() : path;
            request(session -> session.get(url), data -> {
                loading = false;
                notice.setVisibility(View.GONE);
                String next = data.toString();
                try {
                    if (older || !next.equals(snapshot) || this instanceof Chat chat && chat.pendingTurn > 0) {
                        render(data, older);
                    } else if (this instanceof Chat chat) chat.markRead();
                    if (!older) snapshot = next;
                } catch (JSONException invalid) {
                    problem("Unexpected chat data. Check the Herdr server.");
                }
            }, message -> {
                loading = false;
                boolean manual = older && this instanceof Chat chat && chat.pendingTurn == 0;
                problem(message + (manual ? " Tap Load earlier messages to retry." : " Retrying…"));
            });
        }

        void problem(String message) {
            notice.setTextColor(ERROR);
            notice.setText(message);
            notice.setVisibility(View.VISIBLE);
        }

        abstract void render(JSONObject data, boolean older) throws JSONException;
    }

    private final class Chats extends Page {
        final Switch alerts = alertSwitch(getString(R.string.decision_alerts));
        final Switch completions = alertSwitch("Completion alerts");

        Chats() {
            super("chats");
            TextView title = text("Chats", 27, INK, true);
            pad(title, 8, 0);
            header.addView(title, stretch());
            Button unpair = button("Unpair", false);
            unpair.setOnClickListener(v -> new AlertDialog.Builder(MainActivity.this)
                    .setTitle("Unpair this device?").setMessage("Your drafts will be cleared.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Unpair", (dialog, which) -> {
                        unpair.setEnabled(false);
                        request(session -> session.post("logout", new JSONObject()), result -> disconnect(), error -> {
                            unpair.setEnabled(true);
                            Toast.makeText(MainActivity.this, error, Toast.LENGTH_LONG).show();
                        });
                    }).show());
            header.addView(unpair);
            scroll.setBackgroundColor(WHITE);
            alerts.setOnClickListener(v -> {
                Alerts.toggle(MainActivity.this);
                syncAlerts();
            });
            body.addView(alerts);
            completions.setOnClickListener(v ->
                    Alerts.setCompletionsEnabled(MainActivity.this, completions.isChecked()));
            body.addView(completions);
            syncAlerts();
        }

        Switch alertSwitch(String title) {
            Switch toggle = new Switch(MainActivity.this);
            toggle.setText(title);
            toggle.setTextColor(INK);
            toggle.setMinHeight(dp(54));
            pad(toggle, 18, 4);
            return toggle;
        }

        void syncAlerts() {
            alerts.setChecked(Alerts.enabled(MainActivity.this));
            completions.setVisibility(alerts.isChecked() ? View.VISIBLE : View.GONE);
            completions.setChecked(Alerts.completionsEnabled(MainActivity.this));
        }

        @Override void render(JSONObject data, boolean older) throws JSONException {
            JSONArray list = data.getJSONArray("chats");
            items.removeAllViews();
            if (list.length() == 0) items.addView(hint("No workspace chats yet."));
            for (int i = 0; i < list.length(); i++) {
                JSONObject chat = list.getJSONObject(i);
                String id = chat.getString("id"), name = chat.getString("name").trim();
                if (name.isEmpty()) throw new JSONException("Missing workspace name");
                String status = chat.getString("status"), draft = drafts.getString(id, "");
                int unread = chat.getInt("unread");
                LinearLayout line = row(), details = column(), meta = column();
                pad(line, 16, 14);
                line.setBackground(new RippleDrawable(ColorStateList.valueOf(0x22006e83), null, rounded(WHITE, 0)));
                line.setOnClickListener(v -> open(id));
                TextView avatar = text(name.substring(0, name.offsetByCodePoints(0, 1)), 20, WHITE, true);
                avatar.setBackground(rounded(ACCENT, 24));
                avatar.setGravity(Gravity.CENTER);
                line.addView(avatar, dp(48), dp(48));
                pad(details, 12, 0);
                details.addView(singleLine(name, 17, INK, true));
                String preview = switch (status) {
                    case "working" -> "Working…";
                    case "error" -> "No confirmed reply. Check progress.";
                    default -> chat.optString("preview", "");
                };
                if (!draft.isEmpty()) preview = "Draft: " + draft;
                boolean waiting = status.equals("waiting");
                if (waiting) preview = "Decision · " + preview;
                details.addView(singleLine(preview.isEmpty() ? "Ready" : preview, 15, waiting ? ACCENT : MUTED, false));
                line.addView(details, stretch());
                meta.setGravity(Gravity.END);
                if (!chat.isNull("updatedAt")) {
                    meta.addView(text(time(chat.getLong("updatedAt")), 12, unread > 0 ? ACCENT : MUTED, false));
                }
                if (unread > 0) {
                    TextView badge = text(String.valueOf(unread), 13, WHITE, true);
                    badge.setContentDescription(unread + " unread");
                    badge.setBackground(rounded(ACCENT, 14));
                    pad(badge, 8, 2);
                    meta.addView(badge);
                }
                line.addView(meta);
                items.addView(line);
            }
        }
    }

    private final class Chat extends Page {
        static final String LIST = "List desktop chats", LEAD = "Back to lead";
        final String id;
        final TreeMap<Long, JSONObject> turns = new TreeMap<>();
        final TextView name = singleLine("", 18, INK, true), status = text("", 14, MUTED, false);
        final TextView target = singleLine("", 15, ACCENT, true);
        final Button desktop = button("", false);
        final TextView sendError = text("", 14, ERROR, false);
        final EditText message = field("Message", InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        final Button send = button("Send", true);
        boolean more, sending, reading, working = true;
        String listRequest;
        long readThrough, pendingTurn;

        Chat(String id, long turn) {
            super("chats/" + id);
            this.id = id;
            pendingTurn = Math.max(0, turn);
            Button back = button("Chats", false);
            back.setOnClickListener(v -> open(null));
            header.addView(back);
            LinearLayout labels = column();
            labels.addView(name);
            target.setVisibility(View.GONE);
            labels.addView(target);
            labels.addView(status);
            header.addView(labels, stretch());
            desktop.setVisibility(View.GONE);
            header.addView(desktop);
            scroll.setBackgroundColor(WALL);
            pad(items, 12, 8);
            scroll.setOnScrollChangeListener((v, x, y, oldX, oldY) -> markRead());
            scroll.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
                if (pendingTurn == 0 && atBottom(ob - ot)) scroll.scrollTo(0, items.getHeight());
                scroll.post(this::markRead);
            });
            LinearLayout composer = row();
            pad(composer, 12, 10);
            message.setMaxLines(5);
            message.setText(drafts.getString(id, ""));
            message.setSelection(message.length());
            message.addTextChangedListener(new TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
                @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
                @Override public void afterTextChanged(Editable s) {
                    sendError.setVisibility(View.GONE);
                    updateSend();
                }
            });
            send.setOnClickListener(v -> send());
            updateSend();
            LayoutParams input = stretch();
            input.setMarginEnd(dp(8));
            composer.addView(message, input);
            composer.addView(send);
            body.addView(composer);
            sendError.setVisibility(View.GONE);
            pad(sendError, 16, 6);
            body.addView(sendError);
        }

        void saveDraft() {
            drafts.edit().putString(id, message.getText().toString()).apply();
        }

        void updateSend() {
            boolean ready = !working && !sending;
            desktop.setEnabled(ready);
            desktop.setAlpha(ready ? 1 : 0.5f);
            send.setEnabled(ready && !message.getText().toString().trim().isEmpty());
            send.setAlpha(send.isEnabled() ? 1 : 0.5f);
        }

        void confirmed(String requestId) {
            if (!requestId.equals(drafts.getString("request:" + id, null))) return;
            if (message.getText().toString().trim().equals(drafts.getString("sent:" + id, null))) {
                message.setText("");
                saveDraft();
            }
            drafts.edit().remove("request:" + id).remove("sent:" + id).apply();
        }

        void send() {
            String content = message.getText().toString().trim();
            if (content.length() > 8000) {
                message.setError("Send up to 8,000 characters at a time.");
                return;
            }
            String requestId = content.equals(drafts.getString("sent:" + id, null))
                    ? drafts.getString("request:" + id, null) : UUID.randomUUID().toString();
            drafts.edit().putString(id, message.getText().toString())
                    .putString("request:" + id, requestId).putString("sent:" + id, content).apply();
            post(content, requestId, true);
        }

        void command(String content) {
            if (working || sending) return;
            post(content, UUID.randomUUID().toString(), false);
        }

        void post(String content, String requestId, boolean fromComposer) {
            sending = true;
            updateSend();
            sendError.setVisibility(View.GONE);
            request(session -> session.post(path, new JSONObject().put("message", content).put("requestId", requestId)), result -> {
                if (content.equals(LIST)) listRequest = requestId;
                confirmed(requestId);
                sending = false;
                working = true;
                snapshot = null;
                scroll.scrollTo(0, items.getHeight());
                refresh(false);
            }, error -> {
                sending = false;
                updateSend();
                sendError.setText(fromComposer ? getString(R.string.retry_send, error) : error);
                sendError.setVisibility(View.VISIBLE);
            });
        }

        boolean atBottom(int height) {
            return items.getHeight() - scroll.getScrollY() - height < dp(48);
        }

        @Override void render(JSONObject data, boolean older) throws JSONException {
            name.setText(data.getString("name"));
            desktop.setVisibility(data.optBoolean("desktop") ? View.VISIBLE : View.GONE);
            String title = data.optString("target");
            target.setText(title);
            target.setVisibility(title.isEmpty() ? View.GONE : View.VISIBLE);
            desktop.setText(title.isEmpty() ? "Desktop chats" : LEAD);
            desktop.setOnClickListener(v -> command(title.isEmpty() ? LIST : LEAD));
            String state = data.getString("status");
            working = state.equals("working");
            status.setText(switch (state) {
                case "working" -> "Working…";
                case "waiting" -> "Waiting for input";
                case "error" -> "No confirmed reply";
                default -> "Ready";
            });
            status.setTextColor(state.equals("error") ? ERROR : state.equals("idle") ? MUTED : ACCENT);
            updateSend();
            boolean follow = turns.isEmpty() || atBottom(scroll.getHeight());
            int oldHeight = items.getHeight(), oldY = scroll.getScrollY();
            JSONArray rows = data.getJSONArray("turns");
            if (!older && !turns.isEmpty() && rows.length() > 0 && rows.getJSONObject(0).getLong("id") > turns.lastKey()) {
                turns.clear();
            }
            if (turns.isEmpty() || older) {
                more = data.getBoolean("more") && rows.length() > 0
                        && (turns.isEmpty() || rows.getJSONObject(0).getLong("id") < turns.firstKey());
            }
            for (int i = 0; i < rows.length(); i++) {
                JSONObject turn = rows.getJSONObject(i);
                turns.put(turn.getLong("id"), turn);
                confirmed(turn.getString("requestId"));
            }
            if (pendingTurn > 0 && more && pendingTurn < turns.firstKey()) {
                notice.setText("Loading reply…");
                notice.setTextColor(MUTED);
                notice.setVisibility(View.VISIBLE);
                refresh(true);
                return;
            }
            items.removeAllViews();
            if (more) {
                Button earlier = button("Load earlier messages", false);
                earlier.setOnClickListener(v -> refresh(true));
                items.addView(earlier);
            }
            if (turns.isEmpty()) items.addView(hint("Send a message to start this chat."));
            for (JSONObject turn : turns.values()) {
                if (!turn.getString("requestId").startsWith("desktop:")) {
                    bubble(label(turn.getString("message"), INK), turn.getLong("createdAt"), true);
                } else if (!turn.getString("message").equals("Desktop update")) {
                    items.addView(hint(turn.getString("message")));
                }
                switch (turn.getString("state")) {
                    case "working" -> bubble(label("Working…", ACCENT), 0, false);
                    case "error" -> bubble(label("No confirmed reply. Check progress before trying again.", ERROR), 0, false);
                    case "done" -> bubble(reply(turn), turn.getLong("repliedAt"), false)
                            .setTag(turn.getLong("id"));
                }
            }
            View answer = pendingTurn > 0 ? items.findViewWithTag(pendingTurn) : null;
            if (pendingTurn > 0 && answer == null) {
                items.removeAllViews();
                problem("This reply is no longer available.");
                return;
            }
            scroll.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
                @Override public boolean onPreDraw() {
                    scroll.getViewTreeObserver().removeOnPreDrawListener(this);
                    if (answer != null) {
                        scroll.scrollTo(0, answer.getTop() - items.getPaddingTop());
                        pendingTurn = 0;
                    } else if (older) scroll.scrollTo(0, oldY + items.getHeight() - oldHeight);
                    else if (follow) scroll.scrollTo(0, items.getHeight());
                    markRead();
                    return true;
                }
            });
        }

        View reply(JSONObject turn) throws JSONException {
            String content = turn.getString("reply");
            if (desktop.getVisibility() != View.VISIBLE || !turn.getString("requestId").equals(listRequest)
                    || turn.getLong("id") != turns.lastKey()) return label(content, INK);
            String[] lines = content.split("\n");
            LinearLayout choices = column();
            for (String line : lines) {
                int number = choices.getChildCount() + 1;
                if (!line.startsWith(number + ". ")) return label(content, INK);
                Button choice = button(line, false);
                choice.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                choice.setOnClickListener(v -> command("Switch to chat " + number));
                choices.addView(choice);
            }
            return choices;
        }

        TextView label(String content, int color) {
            TextView label = text(content, 16, color, false);
            label.setTextIsSelectable(true);
            return label;
        }

        View bubble(View content, long at, boolean mine) {
            LinearLayout bubble = column();
            bubble.setBackground(rounded(mine ? 0xffccf3e8 : WHITE, 17));
            pad(bubble, 14, 9);
            bubble.addView(content);
            if (at != 0) {
                TextView stamp = text(time(at), 12, MUTED, false);
                stamp.setGravity(Gravity.END);
                bubble.addView(stamp);
            }
            LayoutParams size = new LayoutParams(WRAP_CONTENT, WRAP_CONTENT);
            size.gravity = mine ? Gravity.END : Gravity.START;
            if (mine) size.setMarginStart(dp(32));
            else size.setMarginEnd(dp(32));
            size.bottomMargin = dp(10);
            items.addView(bubble, size);
            return bubble;
        }

        void markRead() {
            if (pendingTurn > 0 || !resumed || page != this || reading || !hasWindowFocus()
                    || items.isLayoutRequested()) return;
            int top = scroll.getScrollY(), bottom = top + scroll.getHeight();
            for (int i = items.getChildCount() - 1; i >= 0; i--) {
                View child = items.getChildAt(i);
                if (child.getBottom() <= top) return;
                if (child.getBottom() > bottom || !(child.getTag() instanceof Long through)) continue;
                if (through <= readThrough) return;
                reading = true;
                request(session -> session.post(path + "/read", new JSONObject().put("through", through)), result -> {
                    reading = false;
                    readThrough = through;
                    Alerts.dismissThrough(MainActivity.this, id, through);
                    markRead();
                }, error -> {
                    reading = false;
                    problem(error);
                });
                return;
            }
        }
    }

    private String time(long at) {
        int flags = DateUtils.isToday(at) ? DateUtils.FORMAT_SHOW_TIME : DateUtils.FORMAT_SHOW_DATE | DateUtils.FORMAT_ABBREV_MONTH;
        return DateUtils.formatDateTime(this, at, flags);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void pad(View v, int x, int y) {
        v.setPadding(dp(x), dp(y), dp(x), dp(y));
    }

    private LayoutParams spaced(int top) {
        LayoutParams size = new LayoutParams(MATCH_PARENT, WRAP_CONTENT);
        size.topMargin = dp(top);
        return size;
    }

    private LayoutParams stretch() {
        return new LayoutParams(0, WRAP_CONTENT, 1);
    }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    private LinearLayout row() {
        LinearLayout layout = new LinearLayout(this);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(radius));
        return background;
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView label = new TextView(this);
        label.setText(value);
        label.setTextSize(size);
        label.setTextColor(color);
        if (bold) label.setTypeface(Typeface.DEFAULT_BOLD);
        return label;
    }

    private TextView singleLine(String value, int size, int color, boolean bold) {
        TextView label = text(value, size, color, bold);
        label.setSingleLine();
        label.setEllipsize(TextUtils.TruncateAt.END);
        return label;
    }

    private TextView hint(String value) {
        TextView hint = text(value, 16, MUTED, false);
        hint.setGravity(Gravity.CENTER);
        pad(hint, 16, 36);
        return hint;
    }

    private EditText field(String hint, int flags) {
        EditText field = new EditText(this);
        field.setHint(hint);
        field.setTextColor(INK);
        field.setHintTextColor(MUTED);
        field.setTextSize(16);
        field.setSingleLine((flags & InputType.TYPE_TEXT_FLAG_MULTI_LINE) == 0);
        field.setInputType(InputType.TYPE_CLASS_TEXT | flags);
        field.setMinHeight(dp(48));
        GradientDrawable frame = rounded(WHITE, 20);
        frame.setStroke(dp(1), 0xffb7ccd3);
        field.setBackground(frame);
        pad(field, 16, 11);
        return field;
    }

    private Button button(String title, boolean primary) {
        Button button = new Button(this);
        button.setText(title);
        button.setAllCaps(false);
        button.setTextSize(16);
        button.setTextColor(primary ? WHITE : ACCENT);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x22000000),
                rounded(primary ? ACCENT : BAR, 20), null));
        button.setStateListAnimator(null);
        button.setMinHeight(dp(48));
        pad(button, 14, 8);
        return button;
    }
}
