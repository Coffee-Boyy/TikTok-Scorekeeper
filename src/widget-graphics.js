const tau = Math.PI * 2;
const palette = ["#8d73ff", "#4acbd3", "#ff87bd", "#ffc875", "#78a4ff", "#a8efad"];
const wheelStyles = {
  aurora: { core: "#242045", glass: "#39305b", rim: "#19162d", colors: palette },
  solar: { core: "#3d2022", glass: "#75412c", rim: "#33232b", colors: ["#f9df93", "#f09b66", "#ffd1a0", "#d78362"] },
  velvet: { core: "#351329", glass: "#612753", rim: "#29142e", colors: ["#d891dd", "#f68ead", "#a58dec", "#fec0ac"] }
};
export const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

function sizeCanvas(canvas, ctx, width, height) {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const pixelsWide = Math.round(width * ratio);
  const pixelsHigh = Math.round(height * ratio);
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function wheelSections(options) {
  const parts = options.map(line => {
    const [label, weight] = line.split("|");
    const number = Number(weight);
    return { label: label.trim(), weight: Number.isInteger(number) && number >= 1 && number <= 1_000_000 ? number : 1 };
  }).filter(part => part.label);
  const total = parts.reduce((sum, part) => sum + part.weight, 0);
  let start = 0;
  return parts.map(part => {
    const end = start + part.weight / total * tau;
    const section = { ...part, start, end };
    start = end;
    return section;
  });
}

export class PrizeWheel {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.sections = [];
    this.angle = 0;
    this.skin = wheelStyles.aurora;
    this.accent = "#25f4ee";
    this.resize = new ResizeObserver(() => this.paint());
    this.resize.observe(canvas);
  }

  configure(options, accent, skin) {
    const signature = JSON.stringify([options, accent, skin]);
    if (this.signature === signature) return;
    this.signature = signature;
    this.sections = wheelSections(options);
    this.skin = wheelStyles[skin] || wheelStyles.aurora;
    this.accent = skin === "solar" ? "#ffe083" : skin === "velvet" ? "#ff8fb7" : accent;
    this.paint();
  }

  paint() {
    const { canvas, ctx } = this;
    const diameter = canvas.clientWidth;
    if (!diameter || !ctx) return;
    sizeCanvas(canvas, ctx, diameter, diameter);
    ctx.clearRect(0, 0, diameter, diameter);
    const center = diameter / 2;
    const rim = center - 9;
    const radius = rim - 10;
    if (radius <= 0) return;
    ctx.save();
    ctx.translate(center, center);
    ctx.fillStyle = this.skin.rim;
    ctx.strokeStyle = "#9891b7";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, rim, 0, tau);
    ctx.fill();
    ctx.stroke();
    for (const [index, { start, end, label }] of this.sections.entries()) {
      const { colors } = this.skin;
      const color = index % 3 === 0 ? this.accent : colors[index % colors.length];
      const gradient = ctx.createRadialGradient(0, 0, 3, 0, 0, radius);
      gradient.addColorStop(0, this.skin.core);
      gradient.addColorStop(.7, this.skin.glass);
      gradient.addColorStop(1, color);
      ctx.fillStyle = gradient;
      ctx.strokeStyle = "#e7ddfa44";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, radius, start - Math.PI / 2, end - Math.PI / 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      if (end - start < .15 || radius < 55) continue;
      ctx.save();
      ctx.rotate((start + end) / 2 - Math.PI / 2);
      ctx.font = "700 " + Math.max(10, Math.min(15, radius / 9)) + "px Segoe UI, sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const available = radius * .66 - 10;
      let text = label;
      while (text.length > 2 && ctx.measureText(text === label ? text : text + "…").width > available) text = text.slice(0, -1);
      if (text !== label) text += "…";
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#19142db8";
      ctx.strokeText(text, radius - 8, 0, available);
      ctx.fillStyle = "#fff";
      ctx.fillText(text, radius - 8, 0, available);
      ctx.restore();
    }
    for (let index = 0; index < 32; index++) {
      const angle = index * tau / 32;
      ctx.fillStyle = index % 4 === 0 ? this.accent : "#dfd5ff94";
      ctx.beginPath();
      ctx.arc(Math.cos(angle) * (rim - 4.5), Math.sin(angle) * (rim - 4.5), index % 4 === 0 ? 2 : 1, 0, tau);
      ctx.fill();
    }
    ctx.fillStyle = "#1b1831";
    ctx.strokeStyle = this.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, Math.min(radius * .16, 24), 0, tau);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#e8e4ff";
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(6, 0);
    ctx.lineTo(0, 6);
    ctx.lineTo(-6, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  land(label, animate, reveal, pointer, fast) {
    const chosen = this.sections.find(section => section.label === label);
    let previous = this.angle;
    if (this.spin?.playState === "running") {
      const rotation = new DOMMatrixReadOnly(getComputedStyle(this.canvas).transform);
      previous = (Math.atan2(rotation.b, rotation.a) * 180 / Math.PI + 360) % 360;
    }
    this.spin?.cancel();
    this.spin = undefined;
    const pointerAngle = { top: 0, right: 90, bottom: 180, left: 270 }[pointer] || 0;
    const target = chosen ? (360 + pointerAngle - (chosen.start + chosen.end) * 90 / Math.PI) % 360 : 0;
    const landing = previous + ((target - previous + 360) % 360);
    this.angle = landing % 360;
    this.canvas.style.transform = "rotate(" + this.angle + "deg)";
    if (!chosen || !animate || reducedMotion.matches) {
      reveal();
      return;
    }
    this.spin = this.canvas.animate(
      [{ transform: "rotate(" + previous + "deg)" }, { transform: "rotate(" + (landing + (fast ? 360 : 1440)) + "deg)" }],
      { duration: fast ? 720 : 2550, easing: "cubic-bezier(.12,.67,.14,1)" }
    );
    this.spin.onfinish = reveal;
  }

  destroy() {
    this.spin?.cancel();
    this.resize.disconnect();
  }
}

function drawSpark(ctx, particle, age, x, y) {
  const fade = Math.max(0, 1 - age / particle.life);
  const size = particle.size * (.55 + fade * .45);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(particle.angle + age * particle.spin);
  ctx.globalAlpha = fade;
  ctx.fillStyle = particle.color;
  if (particle.shape === "heart") {
    ctx.beginPath();
    ctx.moveTo(0, size * .65);
    ctx.bezierCurveTo(-size * 1.6, -size * .3, -size * .5, -size, 0, -size * .32);
    ctx.bezierCurveTo(size * .5, -size, size * 1.6, -size * .3, 0, size * .65);
    ctx.fill();
  } else if (particle.shape === "shard") {
    ctx.beginPath();
    ctx.moveTo(0, -size * 1.5);
    ctx.lineTo(size * .55, 0);
    ctx.lineTo(0, size * 1.5);
    ctx.lineTo(-size * .55, 0);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.fillRect(-size, -.8, size * 2, 1.6);
  }
  ctx.restore();
}

export class Effects {
  constructor(canvas, caption) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.caption = caption;
    this.bursts = [];
  }

  play(effect, accent, config = {}) {
    const now = performance.now();
    const like = effect.type === "like";
    this.accent = accent;
    this.caption.querySelector(".effect-label").textContent = like ? "Live reaction" : "Gift received";
    const message = like ? (effect.count > 1 ? effect.count + " likes" : "Like") : effect.text || "Gift";
    this.caption.querySelector("strong").textContent = !like && effect.count >= 100 ? message + " ×" + effect.count : message;
    this.caption.querySelector(".effect-viewer").textContent = effect.name;
    this.caption.hidden = false;
    this.until = now + 2050;
    if (!reducedMotion.matches && this.ctx) {
      const color = config.effectPalette === "accent" ? accent
        : config.effectPalette === "pastel" ? like ? "#ffc1df" : "#c0eccf"
        : like ? "#ff96c9" : accent;
      const colors = config.effectPalette === "accent" ? [accent, "#f7f4ff", accent]
        : config.effectPalette === "pastel" ? [color, "#f7f0ff", "#dccdfb"]
        : [color, "#ece5ff", like ? "#ab85ff" : "#ffd58b"];
      const fountain = config.effectStyle === "fountain";
      const height = (config.effectHeight || 100) / 100;
      const count = Math.min(52, Math.max(16, Number(effect.count) * 1.5 || 0));
      const particles = Array.from({ length: count }, (_, index) => {
        const angle = fountain ? -Math.PI / 2 + (Math.random() - .5) * 1.42 : Math.random() * tau;
        const speed = 70 + Math.random() * Math.min(270, innerWidth * .48);
        return {
          angle, vx: Math.cos(angle) * speed, vy: (Math.sin(angle) * speed * .8 - 54) * height,
          size: 2 + Math.random() * (index % 3 === 0 ? 11 : 5), color: colors[index % 3],
          spin: (Math.random() - .5) * 6, life: .65 + Math.random() * .85,
          shape: index % 3 === 0 && like ? "heart" : index % 4 === 0 ? "trail" : "shard"
        };
      });
      this.bursts.push({ now, color, particles, fountain });
      this.bursts = this.bursts.slice(-3);
      this.canvas.hidden = false;
    }
    if (!this.frame) this.frame = requestAnimationFrame(time => this.draw(time));
  }

  draw(now) {
    const { canvas, ctx } = this;
    this.frame = undefined;
    this.bursts = this.bursts.filter(burst => now - burst.now < 1520);
    if (this.bursts.length && !reducedMotion.matches) {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      sizeCanvas(canvas, ctx, width, height);
      ctx.clearRect(0, 0, width, height);
      const x = width / 2;
      for (const burst of this.bursts) {
        const y = height * (burst.fountain ? .94 : .61);
        const age = Math.max(0, (now - burst.now) / 1000);
        ctx.save();
        if (age < .57) {
          const radius = 18 + age * Math.min(330, width * .58);
          ctx.globalAlpha = (.57 - age) * .9;
          ctx.strokeStyle = burst.color;
          ctx.lineWidth = 1.7;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, tau);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(x, y, radius * .72, 0, tau);
          ctx.stroke();
        }
        ctx.restore();
        for (const particle of burst.particles) {
          if (age >= particle.life) continue;
          drawSpark(ctx, particle, age, x + particle.vx * age, y + particle.vy * age + 72 * age * age);
        }
      }
    } else canvas.hidden = true;
    this.caption.hidden = now >= this.until;
    if (!this.caption.hidden || this.bursts.length) this.frame = requestAnimationFrame(time => this.draw(time));
  }

  clear() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.bursts = [];
    this.canvas.hidden = true;
    this.caption.hidden = true;
  }
}
