"use client";

/** Shows a region of a stored full-page screenshot (no extra image processing needed). */
export default function RegionPreview({
  src,
  imageWidth,
  box,
  maxWidth = 360,
  maxHeight = 260,
  scale = 1,
}: {
  src: string;
  imageWidth: number;
  box: [number, number, number, number] | undefined | null;
  maxWidth?: number;
  maxHeight?: number;
  /** Screenshot pixels per CSS pixel (2 for high-resolution captures). Boxes are in CSS pixels. */
  scale?: number;
}) {
  if (!box || box[2] <= 0 || box[3] <= 0) return <div className="text-xs text-gray-400">no preview</div>;
  const [x, y, w, h] = box.map((v) => v * scale);
  const fit = Math.min(1, maxWidth / w);
  return (
    <div className="overflow-hidden rounded border border-gray-200 bg-gray-50" style={{ width: Math.max(8, w * fit), height: Math.max(8, Math.min(h * fit, maxHeight)) }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" loading="lazy" style={{ width: imageWidth * fit, maxWidth: "none", marginLeft: -x * fit, marginTop: -y * fit }} />
    </div>
  );
}
