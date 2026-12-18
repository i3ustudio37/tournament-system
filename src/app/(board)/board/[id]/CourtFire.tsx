'use client';

import { useEffect, useRef } from 'react';
import styles from './board.module.css';

/** Canvas 176: crisp crimson particles from the left edge, behind the text. */
export function CourtFire() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const ink = getComputedStyle(element);
    const ramp = [800, 700, 600, 500, 400, 300, 200, 100].map((step) => ink.getPropertyValue(`--crimson-${step}`).trim());
    let width = 0, height = 0, frame = 0, last = 0, time = 0, supply = 0;
    type Particle = { x: number; y: number; vx: number; vy: number; t: number; life: number; size: number; seed: number; alpha: number };
    let particles: Particle[] = [];
    const random = (low: number, high: number) => low + Math.random() * (high - low);
    function resize() {
      width = element!.clientWidth; height = element!.clientHeight;
      const ratio = window.devicePixelRatio || 1;
      element!.width = Math.round(width * ratio); element!.height = Math.round(height * ratio);
      context!.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    function draw(stamp: number) {
      frame = 0;
      if (document.hidden || media.matches) { last = 0; return; }
      const dt = last ? Math.min(.05, (stamp - last) / 1_000) : .016;
      last = stamp; time += dt;
      supply += dt * 150 * (.55 + .45 * Math.max(0, Math.sin(time * 2.2) + .6 * Math.sin(time * 5.3)));
      while (supply >= 1) {
        supply--;
        const center = height * (.5 + .32 * Math.sin(time * 1.3) * Math.sin(time * .7));
        particles.push({ x: random(2, 10), y: Math.max(height * .08, Math.min(height * .92, center + random(-.2, .2) * height)), vx: random(110, 190), vy: random(-14, 14), t: 0, life: random(1, 1.9), size: random(1, 3.2), seed: random(0, 100), alpha: random(.55, .95) });
      }
      context!.clearRect(0, 0, width, height);
      particles = particles.filter((particle) => (particle.t += dt) < particle.life);
      for (const p of particles) {
        const noise = Math.sin(p.x * .031 + time * 2.7 + p.seed) * .55 + Math.sin(p.y * .11 - p.x * .017 + time * 4.3 + p.seed * 1.7) * .3;
        p.vx = (p.vx + 150 * dt) * Math.exp(-.35 * dt); p.vy = (p.vy + noise * 260 * dt) * Math.exp(-2.2 * dt);
        p.x += p.vx * dt; p.y += p.vy * dt;
        const life = p.t / p.life;
        context!.globalAlpha = p.alpha * (life < .06 ? life / .06 : Math.pow(1 - (life - .06) / .94, 1.2));
        context!.fillStyle = ramp[Math.min(ramp.length - 1, Math.floor(life * ramp.length))];
        context!.beginPath(); context!.arc(p.x, p.y, p.size * (1 - .4 * life), 0, Math.PI * 2); context!.fill();
      }
      context!.globalAlpha = 1;
      frame = requestAnimationFrame(draw);
    }
    function resume() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0; last = 0;
      if (media.matches) { particles = []; context!.clearRect(0, 0, width, height); }
      else if (!document.hidden) frame = requestAnimationFrame(draw);
    }
    const observer = new ResizeObserver(resize); observer.observe(element); resize(); resume();
    document.addEventListener('visibilitychange', resume); media.addEventListener('change', resume);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); document.removeEventListener('visibilitychange', resume); media.removeEventListener('change', resume); };
  }, []);
  return <canvas ref={canvas} className={styles.fire} aria-hidden="true" />;
}
