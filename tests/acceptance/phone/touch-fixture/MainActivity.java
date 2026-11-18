package dev.kakabaka.touchproof;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.util.Log;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;

public final class MainActivity extends Activity {
    private String token;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        token = getIntent().getStringExtra("token");
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(24), dp(28), dp(24), dp(20));
        page.setBackgroundColor(Color.WHITE);
        setContentView(page);

        page.addView(button("Ordinary target"), new LinearLayout.LayoutParams(-1, dp(58)));
        LinearLayout pair = new LinearLayout(this);
        pair.setGravity(Gravity.CENTER_VERTICAL);
        page.addView(pair, new LinearLayout.LayoutParams(-1, dp(66)));
        pair.addView(button("Tiny"), new LinearLayout.LayoutParams(dp(54), dp(28)));
        pair.addView(button("Neighbor"), new LinearLayout.LayoutParams(dp(105), dp(48)));

        FrameLayout overlap = new FrameLayout(this);
        page.addView(overlap, new LinearLayout.LayoutParams(-1, dp(64)));
        overlap.addView(button("Covered target"), new FrameLayout.LayoutParams(dp(232), dp(64)));
        FrameLayout.LayoutParams position = new FrameLayout.LayoutParams(dp(100), dp(64));
        position.leftMargin = dp(91);
        overlap.addView(button("Overlay"), position);

        Button doubleTarget = button("Double target");
        page.addView(doubleTarget, new LinearLayout.LayoutParams(-1, dp(56)));
        doubleTarget.setOnTouchListener((view, event) -> {
            GestureDetector detector = (GestureDetector) view.getTag();
            detector.onTouchEvent(event);
            event("Double target", event);
            return true;
        });
        doubleTarget.setTag(new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent event) { return true; }
            @Override public boolean onDoubleTap(MotionEvent event) {
                Log.i("KakaTouchProof", token + " recognized double");
                return true;
            }
        }));
    }

    private Button button(String name) {
        Button button = new Button(this);
        button.setText(name);
        button.setAllCaps(false);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(0);
        button.setMinimumHeight(0);
        button.setPadding(0, 0, 0, 0);
        button.setOnClickListener(view -> Log.i("KakaTouchProof", token + " click " + name));
        button.setOnLongClickListener(view -> {
            Log.i("KakaTouchProof", token + " long " + name);
            return true;
        });
        button.setOnTouchListener((view, event) -> {
            event(name, event);
            return false;
        });
        return button;
    }

    private void event(String target, MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL)
            Log.i("KakaTouchProof", token + " event " + action + " " + event.getEventTime()
                + " " + Math.round(event.getRawX()) + " " + Math.round(event.getRawY()) + " " + target);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
