export function RadialGlowBackground() {
  return (
    <div
      className="absolute inset-0 pointer-events-none"
      style={{
        zIndex: 0,
        backgroundImage: "radial-gradient(ellipse at top, rgb(255 255 255 / 2%), transparent 60%)",
      }}
    />
  );
}
