export function CampusBackdrop() {
  return (
    <div
      className="campus-backdrop pointer-events-none fixed inset-0 z-0 overflow-hidden"
      aria-hidden="true"
    >
      <img
        src="/images/campus-strangers.webp"
        alt=""
        fetchPriority="high"
        className="h-full w-full object-cover object-[50%_50%]"
      />
      {/* The photo is a bright daytime sky, which is the glare the dark theme is
          meant to remove. The scrim thins it rather than burying it, so the
          campus is recognisable while the page still reads as a dark room. The
          light theme has no scrim at all — the photo was always fully visible
          there. */}
      <div className="campus-scrim absolute inset-0" />
    </div>
  );
}
