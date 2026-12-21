package in.railpulse.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CellTowerRadarPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
