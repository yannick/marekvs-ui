// A tiny canvas line for table rows: no axes, newest value on the right.

import { createEffect, onMount } from "solid-js";
import { cssVar } from "../design/tokens";
import { themeVersion } from "../lib/state";

export function Sparkline(props: { values: () => (number | null)[]; version: () => number; color?: string; width?: number; height?: number }) {
  let c!: HTMLCanvasElement;
  const w = props.width ?? 96;
  const h = props.height ?? 22;
  const draw = () => {
    const dpr = devicePixelRatio || 1;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const vals = props.values().slice(-90);
    const nums = vals.filter((v): v is number => v != null);
    if (nums.length < 2) return;
    const max = Math.max(...nums, 1e-9);
    const step = w / Math.max(1, vals.length - 1);
    const color = props.color ?? cssVar("accent-strong");
    g.beginPath();
    let started = false;
    vals.forEach((v, i) => {
      if (v == null) {
        started = false;
        return;
      }
      const x = i * step;
      const y = h - 2 - (v / max) * (h - 4);
      if (started) g.lineTo(x, y);
      else g.moveTo(x, y);
      started = true;
    });
    g.strokeStyle = color;
    g.lineWidth = 1.25;
    g.stroke();
    g.lineTo(w, h);
    g.lineTo(0, h);
    g.closePath();
    g.fillStyle = `${color}1f`;
    g.fill();
  };
  onMount(draw);
  createEffect(() => {
    props.version();
    themeVersion();
    draw();
  });
  return <canvas ref={c} class="mk-spark" style={{ width: `${w}px`, height: `${h}px` }} />;
}
