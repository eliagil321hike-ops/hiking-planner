package io.github.eliagil321hikeops.topo3d;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.channels.FileChannel;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.GZIPInputStream;

/**
 * A3 (D-088): read-only PMTiles v3 reader for an offline pack file (spec: github.com/protomaps/PMTiles spec/v3).
 * Thread-safe: positional reads on one FileChannel, leaf directories in a small synchronized cache.
 * Tiles are returned decompressed (a WebResourceResponse body is not decoded by the WebView).
 */
final class PMTiles {
    static final class DirEntry {
        final long tileId, offset; final int length, runLength;
        DirEntry(long tileId, long offset, int length, int runLength) { this.tileId = tileId; this.offset = offset; this.length = length; this.runLength = runLength; }
    }

    final File file;
    final int minZoom, maxZoom, tileType, tileCompression, internalCompression;
    final double minLon, minLat, maxLon, maxLat;
    private final long leafOffset, dataOffset;
    private final DirEntry[] root;
    private final FileChannel ch;
    private final Map<Long, DirEntry[]> leaves = new LinkedHashMap<Long, DirEntry[]>(64, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<Long, DirEntry[]> e) { return size() > 64; }
    };

    PMTiles(File file) throws IOException {
        this.file = file;
        this.ch = new RandomAccessFile(file, "r").getChannel();
        ByteBuffer h = read(0, 127);
        byte[] magic = new byte[7];
        h.get(magic);
        if (!"PMTiles".equals(new String(magic, "US-ASCII")) || h.get(7) != 3) throw new IOException("not a PMTiles v3 file: " + file);
        long rootOff = h.getLong(8), rootLen = h.getLong(16);
        leafOffset = h.getLong(40);
        dataOffset = h.getLong(56);
        internalCompression = h.get(97);
        tileCompression = h.get(98);
        tileType = h.get(99);
        minZoom = h.get(100) & 0xff;
        maxZoom = h.get(101) & 0xff;
        minLon = h.getInt(102) / 1e7; minLat = h.getInt(106) / 1e7;
        maxLon = h.getInt(110) / 1e7; maxLat = h.getInt(114) / 1e7;
        root = directory(rootOff, (int) rootLen);
    }

    void close() { try { ch.close(); } catch (IOException ignored) {} }

    private ByteBuffer read(long off, int len) throws IOException {
        ByteBuffer b = ByteBuffer.allocate(len).order(ByteOrder.LITTLE_ENDIAN);
        while (b.hasRemaining()) {
            int n = ch.read(b, off + b.position());
            if (n < 0) throw new IOException("short read");
        }
        b.flip();
        return b;
    }

    static byte[] decompress(byte[] data, int compression) throws IOException {
        if (compression == 1 || compression == 0) return data;      // none / unknown
        if (compression != 2) throw new IOException("compression " + compression + " not supported");
        try (InputStream in = new GZIPInputStream(new ByteArrayInputStream(data))) {
            ByteArrayOutputStream out = new ByteArrayOutputStream(data.length * 3);
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private DirEntry[] directory(long off, int len) throws IOException {
        byte[] raw = new byte[len];
        read(off, len).get(raw);
        ByteBuffer b = ByteBuffer.wrap(decompress(raw, internalCompression));
        int n = (int) varint(b);
        long[] ids = new long[n]; int[] runs = new int[n], lens = new int[n]; long[] offs = new long[n];
        long last = 0;
        for (int i = 0; i < n; i++) { last += varint(b); ids[i] = last; }
        for (int i = 0; i < n; i++) runs[i] = (int) varint(b);
        for (int i = 0; i < n; i++) lens[i] = (int) varint(b);
        for (int i = 0; i < n; i++) {
            long v = varint(b);
            offs[i] = (v == 0 && i > 0) ? offs[i - 1] + lens[i - 1] : v - 1;
        }
        DirEntry[] out = new DirEntry[n];
        for (int i = 0; i < n; i++) out[i] = new DirEntry(ids[i], offs[i], lens[i], runs[i]);
        return out;
    }

    private static long varint(ByteBuffer b) {
        long v = 0; int shift = 0;
        while (true) {
            int x = b.get() & 0xff;
            v |= (long) (x & 0x7f) << shift;
            if ((x & 0x80) == 0) return v;
            shift += 7;
        }
    }

    /** Hilbert tile id (PMTiles spec). */
    static long tileId(int z, long x, long y) {
        long acc = ((1L << (2 * z)) - 1) / 3;
        long n = 1L << z, d = 0, tx = x, ty = y;
        for (long s = n / 2; s > 0; s /= 2) {
            long rx = (tx & s) > 0 ? 1 : 0, ry = (ty & s) > 0 ? 1 : 0;
            d += s * s * ((3 * rx) ^ ry);
            if (ry == 0) {
                if (rx == 1) { tx = s - 1 - tx; ty = s - 1 - ty; }
                long t = tx; tx = ty; ty = t;
            }
        }
        return acc + d;
    }

    private static DirEntry find(DirEntry[] es, long id) {
        int lo = 0, hi = es.length - 1;
        while (lo <= hi) {
            int m = (lo + hi) >>> 1;
            long c = es[m].tileId;
            if (c < id) lo = m + 1; else if (c > id) hi = m - 1; else return es[m];
        }
        if (hi >= 0) {
            DirEntry e = es[hi];
            if (e.runLength == 0 || id - e.tileId < e.runLength) return e;
        }
        return null;
    }

    /** Does the file's area and zoom range contain this tile at all? */
    boolean covers(int z, long x, long y) {
        if (z < minZoom || z > maxZoom) return false;
        double n = Math.pow(2, z);
        double w = x / n * 360 - 180, e = (x + 1) / n * 360 - 180;
        double north = Math.toDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))));
        double south = Math.toDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 1) / n))));
        return e > minLon && w < maxLon && north > minLat && south < maxLat;
    }

    /** The tile's bytes (decompressed), or null when the file has no such tile. */
    byte[] tile(int z, long x, long y) throws IOException {
        if (z < minZoom || z > maxZoom) return null;
        long id = tileId(z, x, y);
        DirEntry[] dir = root;
        for (int depth = 0; depth < 4; depth++) {
            DirEntry e = find(dir, id);
            if (e == null) return null;
            if (e.runLength > 0) {
                byte[] raw = new byte[e.length];
                read(dataOffset + e.offset, e.length).get(raw);
                return decompress(raw, tileCompression);
            }
            long key = leafOffset + e.offset;
            DirEntry[] leaf;
            synchronized (leaves) { leaf = leaves.get(key); }
            if (leaf == null) {
                leaf = directory(key, e.length);
                synchronized (leaves) { leaves.put(key, leaf); }
            }
            dir = leaf;
        }
        return null;
    }
}
