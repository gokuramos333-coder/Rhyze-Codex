import type { ImgHTMLAttributes } from 'react';

type PreviewImageProps = ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean; priority?: boolean; unoptimized?: boolean; src: string };
declare global { interface Window { reviewImages: Record<string, string> } }
export default function PreviewImage({ fill, priority, unoptimized, src, style, ...props }: PreviewImageProps) {
  const layout = fill ? { position: 'absolute' as const, height: '100%', width: '100%', inset: 0 } : {};
  return <img {...props} src={window.reviewImages[src] || src} style={{ ...layout, ...style }} />;
}
