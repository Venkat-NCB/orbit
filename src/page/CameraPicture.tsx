import { useLayoutEffect, useRef } from 'react';

/**
 * Shows the session's one video element over this frame. The element stays where it is in the page,
 * because moving it would pause it: only its class and place change.
 */
export function CameraPicture({ video }: { video: HTMLVideoElement }) {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const cover = () => {
      const { left, top, width, height } = frame.current!.getBoundingClientRect();
      Object.assign(video.style, {
        left: `${left + scrollX}px`,
        top: `${top + scrollY}px`,
        width: `${width}px`,
        height: `${height}px`,
      });
    };
    video.classList.add('orbit-camera-shown');
    cover();
    const observer = new ResizeObserver(cover);
    observer.observe(frame.current!);
    // The frame can also move without changing its own size.
    observer.observe(document.body);
    addEventListener('resize', cover);
    return () => {
      observer.disconnect();
      removeEventListener('resize', cover);
      video.classList.remove('orbit-camera-shown');
      video.removeAttribute('style');
    };
  }, [video]);
  return <div ref={frame} className="camera-frame" role="img" aria-label="Your camera’s picture, mirrored" />;
}
