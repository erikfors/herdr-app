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
import java.util.HashSet;
import java.util.Set;

public final class Alerts extends Service {
    private static final int REQUEST = 43;
    private static final int LISTENER = 1;
    private static final int DECISION = 2;
    private static final String CONNECTION = "connection";
    private static final String DECISIONS = "decisions";
    private final Handler main = new Handler(Looper.getMainLooper());
    private Thread listener;

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("alerts", MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return prefs(context).getBoolean("enabled", false);
    }

    static void toggle(Activity activity) {
        if (enabled(activity)) {
            stop(activity);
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
        context.stopService(new Intent(context, Alerts.class));
        context.getSystemService(NotificationManager.class).cancelAll();
    }

    static void dismiss(Context context, String id) {
        context.getSystemService(NotificationManager.class).cancel(id, DECISION);
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private PendingIntent open(String id) {
        Intent intent = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (id != null) {
            intent.setData(Uri.parse("herdr:chat/" + Uri.encode(id)));
            intent.putExtra("chat", id);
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
        startForeground(LISTENER, new Notification.Builder(this, CONNECTION)
                .setSmallIcon(R.drawable.ic_chat).setContentTitle("Herdr decision alerts")
                .setContentText("Listening for decisions. Turn off in Chats.")
                .setContentIntent(open(null)).setOngoing(true).build());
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
        Set<String> waiting = new HashSet<>();
        for (int i = 0; i < snapshot.length(); i++) {
            JSONObject item = snapshot.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id");
            long turn = item.optLong("turn");
            if (!id.matches("[a-zA-Z0-9_-]{1,80}") || turn < 1) continue;
            waiting.add(id);
            String key = "turn:" + id;
            if (prefs(this).getLong(key, 0) == turn) continue;
            notifications.notify(id, DECISION, new Notification.Builder(this, DECISIONS)
                    .setSmallIcon(R.drawable.ic_chat).setContentTitle("Herdr")
                    .setContentText("finished".equals(item.optString("kind"))
                            ? "A desktop chat finished its turn." : "A workspace needs your decision.")
                    .setCategory(Notification.CATEGORY_MESSAGE)
                    .setContentIntent(open(id)).setAutoCancel(true).build());
            prefs(this).edit().putLong(key, turn).apply();
        }
        for (StatusBarNotification notification : notifications.getActiveNotifications()) {
            if (notification.getId() == DECISION && !waiting.contains(notification.getTag())) {
                dismiss(this, notification.getTag());
            }
        }
    }

    @Override public void onDestroy() {
        if (listener != null) listener.interrupt();
        listener = null;
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
