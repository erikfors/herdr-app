package app.herdr.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.function.Predicate;

public final class Alerts extends Service {
    private static final int REQUEST = 43;
    private static final int LISTENER = 1;
    private static final int ALERT = 2;
    private static final String CONNECTION = "connection";
    private static final String DECISIONS = "decisions";
    private static final String COMPLETIONS = "completions";
    private final Handler main = new Handler(Looper.getMainLooper());
    private Thread listener;

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("alerts", MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return prefs(context).getBoolean("enabled", false);
    }

    static boolean completionsEnabled(Context context) {
        return prefs(context).getBoolean(COMPLETIONS, true);
    }

    static void setCompletionsEnabled(Context context, boolean enabled) {
        prefs(context).edit().putBoolean(COMPLETIONS, enabled).apply();
        if (!enabled) dismiss(context, n -> COMPLETIONS.equals(n.getNotification().getChannelId()));
    }

    static void toggle(Activity activity) {
        if (enabled(activity)) {
            prefs(activity).edit().putBoolean("enabled", false).apply();
            stopListener(activity);
        } else if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(
                Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST);
        } else if (!activity.getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            activity.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName()));
        } else {
            prefs(activity).edit().putBoolean("enabled", true).apply();
            resume(activity);
        }
    }

    static void onPermissionResult(Activity activity, int request, int[] results) {
        if (request == REQUEST && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED
                && !enabled(activity) && Api.load(activity) != null) toggle(activity);
    }

    static void resume(Activity activity) {
        if (enabled(activity) && Api.load(activity) != null) {
            activity.startForegroundService(new Intent(activity, Alerts.class));
        }
    }

    static void stop(Context context) {
        prefs(context).edit().clear().apply();
        stopListener(context);
    }

    private static void stopListener(Context context) {
        context.stopService(new Intent(context, Alerts.class));
        context.getSystemService(NotificationManager.class).cancelAll();
    }

    static void dismissThrough(Context context, String id, long through) {
        if (!enabled(context)) return;
        String prefix = id + ":";
        dismiss(context, n -> n.getTag().startsWith(prefix)
                && Long.parseLong(n.getTag().substring(prefix.length())) <= through);
    }

    private static void dismiss(Context context, Predicate<StatusBarNotification> matches) {
        NotificationManager notifications = context.getSystemService(NotificationManager.class);
        for (StatusBarNotification notification : notifications.getActiveNotifications()) {
            if (notification.getId() == ALERT && matches.test(notification)) {
                notifications.cancel(notification.getTag(), ALERT);
            }
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private PendingIntent open(String id, long turn) {
        Intent intent = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (id != null) {
            intent.setData(Uri.parse("herdr:chat/" + Uri.encode(id) + "/" + turn));
            intent.putExtra("chat", id);
            intent.putExtra("turn", turn);
        }
        return PendingIntent.getActivity(this, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CONNECTION,
                "Alert connection", NotificationManager.IMPORTANCE_LOW));
        notifications.createNotificationChannel(new NotificationChannel(DECISIONS,
                "Workspace decisions", NotificationManager.IMPORTANCE_HIGH));
        notifications.createNotificationChannel(new NotificationChannel(COMPLETIONS,
                "Chat completions", NotificationManager.IMPORTANCE_DEFAULT));
        startForeground(LISTENER, new Notification.Builder(this, CONNECTION)
                .setSmallIcon(R.drawable.ic_chat).setContentTitle("Herdr decision alerts")
                .setContentText("Listening for decisions. Turn off in Chats.")
                .setContentIntent(open(null, 0)).setOngoing(true).build());
        Api api = Api.load(this);
        if (api == null || !enabled(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (listener == null) {
            listener = new Thread(() -> listen(api), "Herdr decisions");
            listener.start();
        }
        return START_STICKY;
    }

    private void listen(Api api) {
        Thread owner = Thread.currentThread();
        int backoff = 1;
        while (!owner.isInterrupted()) {
            try {
                api.watch(snapshot -> main.post(() -> {
                    if (listener == owner && enabled(this)) show(snapshot);
                }));
                backoff = 1;
            } catch (Api.Expired expired) {
                main.post(() -> { if (listener == owner) stop(this); });
                return;
            } catch (IOException offline) {
                backoff = Math.min(60, backoff * 2);
            }
            try {
                Thread.sleep(backoff * 1000L);
            } catch (InterruptedException stopped) {
                return;
            }
        }
    }

    private void show(JSONArray snapshot) {
        NotificationManager notifications = getSystemService(NotificationManager.class);
        SharedPreferences prefs = prefs(this);
        SharedPreferences.Editor changes = prefs.edit();
        Set<String> notified = prefs.getStringSet("notified", Collections.emptySet());
        Set<String> waiting = new HashSet<>();
        boolean completions = completionsEnabled(this);
        for (int i = 0; i < snapshot.length(); i++) {
            JSONObject item = snapshot.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id");
            long turn = item.optLong("turn");
            if (!id.matches("[a-zA-Z0-9_-]{1,80}") || turn < 1) continue;
            String tag = id + ":" + turn;
            if (!waiting.add(tag) || notified.contains(tag)) continue;
            boolean finished = "finished".equals(item.optString("kind"));
            if (finished) {
                String key = "finished:" + id;
                if (turn <= prefs.getLong(key, 0)) continue;
                changes.putLong(key, turn);
                if (!completions) continue;
            }
            if (turn == prefs.getLong("turn:" + id, 0)) continue;
            notifications.notify(tag, ALERT, new Notification.Builder(this, finished ? COMPLETIONS : DECISIONS)
                    .setSmallIcon(R.drawable.ic_chat).setContentTitle("Herdr")
                    .setContentText(finished
                            ? "A desktop chat finished its turn." : "A workspace needs your decision.")
                    .setVisibility(Notification.VISIBILITY_PRIVATE)
                    .setCategory(Notification.CATEGORY_MESSAGE)
                    .setContentIntent(open(id, turn)).setOnlyAlertOnce(true).build());
        }
        if (!waiting.equals(notified)) changes.putStringSet("notified", waiting);
        changes.apply();
        dismiss(this, n -> !waiting.contains(n.getTag()));
    }

    @Override public void onDestroy() {
        if (listener != null) listener.interrupt();
        listener = null;
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
