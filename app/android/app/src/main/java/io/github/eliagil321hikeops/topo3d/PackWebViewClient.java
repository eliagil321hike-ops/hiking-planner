package io.github.eliagil321hikeops.topo3d;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.io.ByteArrayInputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * A3 (D-088): answers map requests from the offline store before the WebView goes to the network.
 *  - OpenFreeMap / Mapterhorn tiles inside an installed pack: always from the pack.
 *  - Single files kept for a pack (style, glyphs, sprites, OSM extract, routing tiles …): only without internet.
 * Everything else goes on exactly as before (Capacitor's own handling of the app's files included).
 */
final class PackWebViewClient extends BridgeWebViewClient {
    private final OfflineStore store;

    PackWebViewClient(Bridge bridge, OfflineStore store) {
        super(bridge);
        this.store = store;
    }

    static WebResourceResponse respond(byte[] body, String type, int status) {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");          // cross-origin fetch() from the page and its workers
        h.put("Cache-Control", "no-store");
        String mime = type, enc = null;
        int semi = type.indexOf(';');
        if (semi > 0) { mime = type.substring(0, semi).trim(); if (type.contains("charset=")) enc = type.substring(type.indexOf("charset=") + 8).trim(); }
        return new WebResourceResponse(mime, enc, status, status == 200 ? "OK" : "Not Found", h, new ByteArrayInputStream(body));
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if ("GET".equals(request.getMethod())) {
            String url = request.getUrl().toString();
            if (url.startsWith("https://") && !"localhost".equals(request.getUrl().getHost())) {
                Object[] t = store.tile(url);
                if (t != null) return respond((byte[]) t[0], (String) t[1], (Integer) t[2]);
                if (!store.online()) {
                    Object[] c = store.cached(url);
                    if (c != null) return respond((byte[]) c[0], (String) c[1], 200);
                }
            }
        }
        return super.shouldInterceptRequest(view, request);
    }
}
