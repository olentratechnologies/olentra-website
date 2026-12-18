"use client";

import { useEffect, useRef } from 'react';
import { useInView, motion, useReducedMotion } from 'framer-motion';
import { gsap } from 'gsap';
import { useGSAP } from '@gsap/react';
import { useSiteFeatures } from '@olentra/site-features/react';

import { stats } from '../data/stats';

function RollingNumber({ value, suffix }) {
  const ref = useRef(null);
  const numberRef = useRef(null);
  const isInView = useInView(ref, { once: true, amount: 0.4 });
  const hasAnimatedRef = useRef(false);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (hasAnimatedRef.current) return;
    if (!isInView && typeof IntersectionObserver !== 'undefined') return;

    hasAnimatedRef.current = true;
    if (value === 0 || reducedMotion) return;
    const counter = { value: 0 };
    const tween = gsap.to(counter, { value, duration: 2, ease: 'power3.out', onUpdate: () => {
      if (numberRef.current) numberRef.current.textContent = Number(value) % 1 ? counter.value.toFixed(2) : Math.round(counter.value);
    }});
    return () => tween.kill();
  }, [isInView, value, suffix, reducedMotion]);
  return (
    <span ref={ref} className="inline-flex items-baseline whitespace-nowrap tabular-nums">
      <><motion.span ref={numberRef} className="whitespace-nowrap">{`${value}`}</motion.span><span>{suffix}</span></>
    </span>
  );
}

const GRID_COLUMNS = { 1: 'md:grid-cols-1 max-w-md', 2: 'md:grid-cols-2', 3: 'md:grid-cols-3' };

export default function ImpactStats() {
  const { features } = useSiteFeatures();
  const visible = stats.filter((item) => features[item.feature] !== false);
  if (!visible.length) return null;
  return (
    <section data-testid="impact-section" data-theme="light" className="py-16 md:py-24 bg-white relative overflow-hidden transition-colors duration-500">
      {/* Background Decor */}
      <div className="absolute inset-0 bg-cyber-grid-light pointer-events-none" />

      <div className="max-w-6xl mx-auto px-6 md:px-10 relative z-10">
        <div className="mb-10 md:mb-12 flex flex-col items-center md:items-start text-center md:text-left">
          <p className="text-[10px] md:text-xs uppercase tracking-[0.25em] text-blue-800 font-bold mb-3">
            TELEMETRY DATA
          </p>
          <h2 className="text-[1.8rem] md:text-[2.2rem] leading-[0.95] tracking-widest text-slate-900 font-black uppercase">
            SYSTEM IMPACT
          </h2>
        </div>

        <div className={`grid grid-cols-1 ${GRID_COLUMNS[visible.length] || 'md:grid-cols-3'} gap-5`}>
          {visible.map((item, index) => (
            <article
              key={item.title}
              data-testid={`stat-${item.title.toLowerCase().replace(/\s/g, '-')}`}
              className="group rounded-xl border border-slate-100 bg-slate-50 hover:bg-white hover:shadow-lg hover:shadow-slate-200/40 transition-all duration-300 px-7 pt-8 pb-6 min-h-[220px] flex flex-col relative overflow-hidden"
            >
              <div className="absolute top-0 left-0 w-full h-1 bg-primary opacity-0 group-hover:opacity-100 transition-opacity duration-300" />

              <h3 className="text-[1.1rem] md:text-[1.25rem] leading-[1.1] text-slate-900 font-bold mb-4 uppercase tracking-wider group-hover:text-primary transition-colors">
                {item.title}
              </h3>
              <p className="text-slate-500 leading-relaxed font-medium text-[13px] md:text-[14px]">
                {item.description}
              </p>

              <div className="mt-auto pt-6 relative z-10">
                <div className="h-px w-full bg-slate-200 mb-6" />
                <div className="flex items-end justify-between gap-4">
                  <span className="font-black tracking-tighter leading-none text-slate-900 group-hover:text-primary transition-colors text-3xl md:text-4xl whitespace-nowrap tabular-nums">
                    <RollingNumber value={item.value} suffix={item.suffix} />
                  </span>
                  <div className="flex shrink-0 items-center gap-2 pb-2">
                    {visible.map((_, dot) => (
                      <span
                        key={dot}
                        className={`w-1.5 h-1.5 rounded-full transition-all duration-500 ${dot === index
                          ? 'bg-primary scale-125'
                          : 'bg-slate-200 group-hover:bg-slate-300'
                          }`}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
