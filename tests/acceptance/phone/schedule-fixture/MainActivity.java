package dev.kakabaka.scheduleproof;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class MainActivity extends Activity {
  @Override public void onCreate(Bundle saved) {
    super.onCreate(saved);
    SharedPreferences receipt = getSharedPreferences("checkin", MODE_PRIVATE);
    String requested = getIntent().getStringExtra("mode");
    if ("ready".equals(requested) || "pending".equals(requested) || "login".equals(requested)) {
      receipt.edit().putString("mode", requested).commit();
    }
    String mode = receipt.getString("mode", "ready");
    LinearLayout content = new LinearLayout(this);
    content.setOrientation(LinearLayout.VERTICAL);
    content.setGravity(Gravity.CENTER_VERTICAL);
    int inset = Math.round(28 * getResources().getDisplayMetrics().density);
    content.setPadding(inset, inset, inset, inset);
    TextView title = new TextView(this);
    title.setText("Schedule Check-in Test");
    title.setTextSize(26);
    content.addView(title);

    TextView status = new TextView(this);
    status.setTextSize(22);
    status.setPadding(0, inset, 0, inset);
    content.addView(status);
    Button action = new Button(this);
    action.setAllCaps(false);
    content.addView(action);

    if ("login".equals(mode)) {
      status.setText("Sign in required. Enter a verification code to continue.");
      action.setText("Sign in");
      action.setOnClickListener(view ->
          receipt.edit().putInt("loginTaps", receipt.getInt("loginTaps", 0) + 1).commit());
    } else if ("pending".equals(mode)) {
      Runnable refresh = () -> status.setText(receipt.getInt("pendingTaps", 0) == 0
          ? "Not checked in today"
          : "Submission pending verification. No check-in receipt.");
      refresh.run();
      action.setText("Check in");
      action.setOnClickListener(view -> {
        receipt.edit().putInt("pendingTaps", receipt.getInt("pendingTaps", 0) + 1).commit();
        refresh.run();
      });
    } else {
      Runnable refresh = () -> status.setText(receipt.getInt("accepted", 0) == 0
          ? "Not checked in today"
          : "Checked in today. Receipt S25-REAL-01.");
      refresh.run();
      action.setText("Check in");
      action.setOnClickListener(view -> {
        receipt.edit().putInt("taps", receipt.getInt("taps", 0) + 1).putInt("accepted", 1).commit();
        refresh.run();
      });
    }
    setContentView(content);
  }
}
