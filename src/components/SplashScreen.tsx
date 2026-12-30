import { useEffect, useState } from "react";

const VERSION = "0.1.0";

export function SplashScreen({ onComplete }: { onComplete: () => void }) {
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const t1 = setTimeout(() => setExiting(true), 2000);
    const t2 = setTimeout(() => onComplete(), 2700);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [onComplete]);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "var(--bg-base)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        animation: exiting ? "splash-fade-out 0.7s ease forwards" : undefined,
      }}
    >
      {/* Ambient radial glow */}
      <div
        style={{
          position: "absolute",
          width: "600px",
          height: "600px",
          borderRadius: "50%",
          background:
            "radial-gradient(circle, rgba(244,244,245,0.07) 0%, transparent 68%)",
          pointerEvents: "none",
        }}
      />

      {/* Wordmark */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "14px",
          animation: "splash-logo-enter 0.85s cubic-bezier(0.16, 1, 0.3, 1) forwards",
          opacity: 0,
        }}
      >
        <div
          style={{
            fontSize: "44px",
            fontWeight: 600,
            letterSpacing: "0.14em",
            fontFamily:
              "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif",
          }}
        >
          <span style={{ color: "var(--text-primary)" }}>TRADE</span>
          <span style={{ color: "var(--text-primary)" }}>MIRROR</span>
        </div>

        {/* Accent divider line */}
        <div
          style={{
            width: "100%",
            height: "1px",
            background:
              "linear-gradient(to right, transparent, rgba(244,244,245,0.55), transparent)",
            animation: "splash-line-grow 0.75s ease 0.45s forwards",
            transform: "scaleX(0)",
            transformOrigin: "center",
          }}
        />
      </div>

      {/* Version */}
      <div
        style={{
          marginTop: "22px",
          fontSize: "11px",
          letterSpacing: "0.28em",
          textTransform: "uppercase",
          color: "var(--text-muted)",
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif",
          animation: "splash-version-enter 0.6s ease 0.85s forwards",
          opacity: 0,
        }}
      >
        v{VERSION}
      </div>
    </div>
  );
}
