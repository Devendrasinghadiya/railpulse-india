package in.railpulse.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.telephony.CellIdentityGsm;
import android.telephony.CellIdentityLte;
import android.telephony.CellIdentityNr;
import android.telephony.CellIdentityWcdma;
import android.telephony.CellInfo;
import android.telephony.CellInfoGsm;
import android.telephony.CellInfoLte;
import android.telephony.CellInfoNr;
import android.telephony.CellInfoWcdma;
import android.telephony.TelephonyManager;

import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.List;

@CapacitorPlugin(
    name = "CellTowerRadar",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        ),
        @Permission(
            alias = "phone",
            strings = {
                Manifest.permission.READ_PHONE_STATE
            }
        )
    }
)
public class CellTowerRadarPlugin extends Plugin {

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (hasAllRadarPermissions()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("fineLocation", true);
            ret.put("phoneState", true);
            call.resolve(ret);
            return;
        }
        requestAllPermissions(call, "permissionsCallback");
    }

    @PermissionCallback
    private void permissionsCallback(PluginCall call) {
        boolean fine = getPermissionState("location") == PermissionState.GRANTED;
        boolean phone = getPermissionState("phone") == PermissionState.GRANTED;
        JSObject ret = new JSObject();
        ret.put("granted", fine);
        ret.put("fineLocation", fine);
        ret.put("phoneState", phone);
        call.resolve(ret);
    }

    private boolean hasAllRadarPermissions() {
        Context ctx = getContext();
        return ActivityCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            && ActivityCompat.checkSelfPermission(ctx, Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED;
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void getTelemetrySnapshot(PluginCall call) {
        Context ctx = getContext();
        boolean hasFine = ActivityCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ActivityCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;

        JSObject ret = new JSObject();
        ret.put("platform", "android");
        ret.put("timestamp", System.currentTimeMillis());
        ret.put("permissionState", hasFine ? "granted" : (hasCoarse ? "coarse-only" : "denied"));

        // 1. Read GPS / LocationManager (works offline with GPS satellite lock)
        Location bestLoc = null;
        if (hasFine || hasCoarse) {
            try {
                LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
                if (lm != null) {
                    for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
                        try {
                            Location candidate = lm.getLastKnownLocation(provider);
                            if (candidate != null && (bestLoc == null || candidate.getTime() > bestLoc.getTime())) {
                                bestLoc = candidate;
                            }
                        } catch (Exception ignored) {}
                    }
                }
            } catch (Exception ignored) {}
        }

        if (bestLoc != null) {
            ret.put("gpsAvailable", true);
            ret.put("lat", bestLoc.getLatitude());
            ret.put("lng", bestLoc.getLongitude());
            ret.put("speedKmh", bestLoc.hasSpeed() ? Math.round(bestLoc.getSpeed() * 3.6f) : 0);
            ret.put("accuracyM", Math.round(bestLoc.getAccuracy()));
            ret.put("altitudeM", bestLoc.hasAltitude() ? Math.round(bestLoc.getAltitude()) : null);
        } else {
            ret.put("gpsAvailable", false);
            ret.put("lat", JSObject.NULL);
            ret.put("lng", JSObject.NULL);
            ret.put("speedKmh", JSObject.NULL);
            ret.put("accuracyM", JSObject.NULL);
            ret.put("altitudeM", JSObject.NULL);
        }

        // 2. Read Hardware Cell Towers (Where is My Train style offline tower reader!)
        JSArray towersArray = new JSArray();
        boolean cellSupported = false;

        if (hasFine) {
            try {
                TelephonyManager tm = (TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
                if (tm != null) {
                    cellSupported = true;
                    List<CellInfo> allCells = tm.getAllCellInfo();
                    if (allCells != null) {
                        for (CellInfo ci : allCells) {
                            JSObject item = parseCellInfo(ci);
                            if (item != null) {
                                towersArray.put(item);
                            }
                        }
                    }
                }
            } catch (Exception ignored) {}
        }

        ret.put("cellSupported", cellSupported);
        ret.put("towers", towersArray);
        call.resolve(ret);
    }

    private JSObject parseCellInfo(CellInfo ci) {
        JSObject obj = new JSObject();
        obj.put("registered", ci.isRegistered());

        if (ci instanceof CellInfoLte) {
            CellInfoLte lte = (CellInfoLte) ci;
            CellIdentityLte id = lte.getCellIdentity();
            int mcc = parseIntSafe(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? id.getMccString() : String.valueOf(id.getMcc()));
            int mnc = parseIntSafe(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? id.getMncString() : String.valueOf(id.getMnc()));
            int tac = id.getTac();
            int cid = id.getCi();
            if (cid == Integer.MAX_VALUE || cid <= 0) return null;
            obj.put("radio", "LTE");
            obj.put("mcc", mcc > 0 ? mcc : 404);
            obj.put("mnc", mnc >= 0 ? mnc : 45);
            obj.put("lac", tac != Integer.MAX_VALUE ? tac : 0);
            obj.put("cid", cid);
            obj.put("pci", id.getPci() != Integer.MAX_VALUE ? id.getPci() : 0);
            obj.put("dbm", lte.getCellSignalStrength().getDbm());
            return obj;
        }

        if (ci instanceof CellInfoGsm) {
            CellInfoGsm gsm = (CellInfoGsm) ci;
            CellIdentityGsm id = gsm.getCellIdentity();
            int mcc = parseIntSafe(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? id.getMccString() : String.valueOf(id.getMcc()));
            int mnc = parseIntSafe(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? id.getMncString() : String.valueOf(id.getMnc()));
            int cid = id.getCid();
            if (cid == Integer.MAX_VALUE || cid <= 0) return null;
            obj.put("radio", "GSM");
            obj.put("mcc", mcc > 0 ? mcc : 404);
            obj.put("mnc", mnc >= 0 ? mnc : 45);
            obj.put("lac", id.getLac() != Integer.MAX_VALUE ? id.getLac() : 0);
            obj.put("cid", cid);
            obj.put("dbm", gsm.getCellSignalStrength().getDbm());
            return obj;
        }

        if (ci instanceof CellInfoWcdma) {
            CellInfoWcdma wc = (CellInfoWcdma) ci;
            CellIdentityWcdma id = wc.getCellIdentity();
            int mcc = parseIntSafe(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? id.getMccString() : String.valueOf(id.getMcc()));
            int mnc = parseIntSafe(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? id.getMncString() : String.valueOf(id.getMnc()));
            int cid = id.getCid();
            if (cid == Integer.MAX_VALUE || cid <= 0) return null;
            obj.put("radio", "3G");
            obj.put("mcc", mcc > 0 ? mcc : 404);
            obj.put("mnc", mnc >= 0 ? mnc : 45);
            obj.put("lac", id.getLac() != Integer.MAX_VALUE ? id.getLac() : 0);
            obj.put("cid", cid);
            obj.put("dbm", wc.getCellSignalStrength().getDbm());
            return obj;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && ci instanceof CellInfoNr) {
            CellInfoNr nr = (CellInfoNr) ci;
            CellIdentityNr id = (CellIdentityNr) nr.getCellIdentity();
            int mcc = parseIntSafe(id.getMccString());
            int mnc = parseIntSafe(id.getMncString());
            long nci = id.getNci();
            if (nci == Long.MAX_VALUE || nci <= 0) return null;
            obj.put("radio", "5G-NR");
            obj.put("mcc", mcc > 0 ? mcc : 405);
            obj.put("mnc", mnc >= 0 ? mnc : 857);
            obj.put("lac", id.getTac() != Integer.MAX_VALUE ? id.getTac() : 0);
            obj.put("cid", (int) (nci & 0x7FFFFFFFL));
            obj.put("pci", id.getPci() != Integer.MAX_VALUE ? id.getPci() : 0);
            obj.put("dbm", nr.getCellSignalStrength().getDbm());
            return obj;
        }

        return null;
    }

    private int parseIntSafe(String s) {
        if (s == null) return -1;
        try {
            return Integer.parseInt(s.trim());
        } catch (Exception e) {
            return -1;
        }
    }

    @PluginMethod
    public void triggerArrivalAlarm(PluginCall call) {
        String title = call.getString("title", "RailPulse Station Alert");
        String body = call.getString("body", "Approaching your destination station!");
        Context ctx = getContext();

        try {
            Vibrator vib = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            if (vib != null) {
                long[] pattern = new long[]{0, 450, 200, 450, 200, 700};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(VibrationEffect.createWaveform(pattern, -1));
                } else {
                    vib.vibrate(pattern, -1);
                }
            }
        } catch (Exception ignored) {}

        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                String chId = "railpulse_alarms";
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    NotificationChannel ch = new NotificationChannel(chId, "Train Arrival Alarms", NotificationManager.IMPORTANCE_HIGH);
                    nm.createNotificationChannel(ch);
                }
                NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, chId)
                    .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true);
                nm.notify((int) (System.currentTimeMillis() % 10000), builder.build());
            }
        } catch (Exception ignored) {}

        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }
}
