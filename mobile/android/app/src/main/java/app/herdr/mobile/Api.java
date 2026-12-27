package app.herdr.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.NetworkSecurityPolicy;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.function.Consumer;

final class Api {
    static final class Expired extends IOException {
        Expired() { super("Pair this device again."); }
    }

    private final String origin;
    private final String cookie;

    private Api(String origin, String cookie) {
        this.origin = origin;
        this.cookie = cookie;
    }

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences("pairing", Context.MODE_PRIVATE);
    }

    static Api load(Context context) {
        SharedPreferences prefs = store(context);
        String host = prefs.getString("origin", null);
        String cookie = prefs.getString("cookie", null);
        if (!BuildConfig.PC_ORIGIN.isEmpty() && !BuildConfig.PC_ORIGIN.equals(host)) return null;
        return host == null || cookie == null ? null : new Api(host, cookie);
    }

    void save(Context context) {
        store(context).edit().putString("origin", origin).putString("cookie", cookie).apply();
    }

    static void clear(Context context) {
        store(context).edit().clear().apply();
    }

    private static String address(String input) throws IOException {
        try {
            URI uri = new URI(input.trim());
            String host = uri.getHost();
            boolean local = "127.0.0.1".equals(host) && "http".equals(uri.getScheme())
                    && NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(host);
            if (host != null && ("https".equals(uri.getScheme()) || local)
                    && uri.getRawUserInfo() == null && uri.getQuery() == null && uri.getFragment() == null
                    && (uri.getPath().isEmpty() || uri.getPath().equals("/")) && uri.getPort() <= 65535) {
                int port = uri.getPort();
                return uri.getScheme() + "://" + host.toLowerCase(Locale.ROOT)
                        + (port < 0 || (!local && port == 443) ? "" : ":" + port);
            }
        } catch (URISyntaxException ignored) {
        }
        throw new IOException("Enter the private HTTPS address without a path.");
    }

    static Api pair(String address, String code) throws IOException {
        Api api = new Api(address(address), null);
        HttpURLConnection connection = api.open("pair");
        try {
            JSONObject request = new JSONObject();
            request.put("code", code.trim());
            api.request(connection, request);
            String header = connection.getHeaderField("Set-Cookie");
            String cookie = header == null ? "" : header.split(";", 2)[0];
            if (!cookie.matches("herdr=[0-9a-f]{64}")) throw new IOException("Invalid pairing response.");
            return new Api(api.origin, cookie);
        } catch (JSONException e) {
            throw new IOException("Invalid pairing code.", e);
        } finally {
            connection.disconnect();
        }
    }

    private HttpURLConnection open(String path) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(origin + "/api/" + path).openConnection();
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(15000);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setRequestProperty("Origin", origin);
        if (cookie != null) connection.setRequestProperty("Cookie", cookie);
        return connection;
    }

    JSONObject get(String path) throws IOException {
        return post(path, null);
    }

    JSONObject post(String path, JSONObject body) throws IOException {
        HttpURLConnection connection = open(path);
        try {
            return request(connection, body);
        } finally {
            connection.disconnect();
        }
    }

    private JSONObject request(HttpURLConnection connection, JSONObject body) throws IOException {
        if (body != null) {
            byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(data.length);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = connection.getOutputStream()) {
                out.write(data);
            }
        }
        int status = connection.getResponseCode();
        if (status == 401 && cookie != null) throw new Expired();
        boolean ok = status >= 200 && status < 300;
        InputStream stream = ok ? connection.getInputStream() : connection.getErrorStream();
        if (stream == null) throw new IOException("Check the Herdr server address.");
        try (BufferedReader in = reader(stream)) {
            String line = in.readLine();
            if (line == null) throw new IOException("No reply from Herdr.");
            JSONObject result = new JSONObject(line);
            if (!ok) throw new IOException(result.optString("error", "Request failed."));
            return result;
        } catch (JSONException e) {
            throw new IOException("Check the Herdr server address.", e);
        }
    }

    private static BufferedReader reader(InputStream in) {
        return new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
    }

    void watch(Consumer<JSONArray> onChange) throws IOException {
        HttpURLConnection connection = open("decisions");
        connection.setReadTimeout(50000);
        connection.setRequestProperty("Accept-Encoding", "identity");
        try {
            if (connection.getResponseCode() == 401) throw new Expired();
            if (connection.getResponseCode() != 200) throw new IOException("Cannot connect to decision alerts.");
            try (BufferedReader in = reader(connection.getInputStream())) {
                String line;
                while (!Thread.currentThread().isInterrupted() && (line = in.readLine()) != null) {
                    if (!line.isEmpty()) onChange.accept(new JSONArray(line));
                }
            }
        } catch (JSONException e) {
            throw new IOException("Invalid decision alert.", e);
        } finally {
            connection.disconnect();
        }
    }
}
