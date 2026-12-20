"use client";

import Image from "next/image";
import { Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import HeroWater from "./hero-water";
import styles from "./home-hero.module.css";

const photos = [
  { src: "/images/hero-butterfly-v2.jpg", width: 1672, height: 941, alt: "A swimmer performing butterfly in a Prime Swim cap", training: false },
  { src: "/images/training-preview/rain-dive-crop.webp", width: 1418, height: 1102, alt: "A swimmer diving into an outdoor pool in the rain", training: true },
  { src: "/images/training-preview/6464-enhanced.webp", width: 1500, height: 1420, alt: "Swimmers practicing in outdoor pool lanes at night", training: true },
  { src: "/images/training-preview/6531.webp", width: 1500, height: 1074, alt: "Prime Swim swimmers splashing together at the end of a pool lane", training: true },
  { src: "/images/training-preview/6834-enhanced.webp", width: 1500, height: 900, alt: "Swimmers training under the pool flags", training: true },
];

export default function HomeHeroPhotos() {
  const [active, setActive] = useState(0);
  const [played, setPlayed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const next = (active + 1) % photos.length;
  const canAdvance = ready[photos[active].src] && ready[photos[next].src];

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(preference.matches);
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (paused || reducedMotion || !canAdvance) return;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) {
        timer = window.setTimeout(() => {
          setPlayed(true);
          setActive(next);
        }, !played && active === 0 ? 1600 : 3000);
      }
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [active, canAdvance, next, paused, played, reducedMotion]);

  return (
    <>
      {photos.map((photo, index) => photo.training && (
        <div
          key={photo.src}
          aria-hidden="true"
          className={`${styles.photo} ${styles.carouselPhoto} ${styles.trainingBackdrop}`}
          data-active={index === active}
          style={{ backgroundImage: `url(${photo.src})` }}
        />
      ))}
      {photos.map((photo, index) => (
        <Image
          key={photo.src}
          src={photo.src}
          alt={photo.alt}
          aria-hidden={index !== active}
          width={photo.width}
          height={photo.height}
          preload={index === 0}
          loading={index === 0 ? undefined : "eager"}
          unoptimized
          sizes="100vw"
          onLoad={() => setReady((previous) => ({ ...previous, [photo.src]: true }))}
          className={`${styles.photo} ${styles.carouselPhoto} ${photo.training ? styles.trainingPhoto : ""}`}
          data-active={index === active}
        />
      ))}
      <HeroWater
        src={photos[active].src}
        containPhoto={photos[active].training}
        mouseMoveOnly
        className={`${styles.photo} ${styles.water} ${styles.carouselWater}`}
      />
      <div className={styles.photoControls}>
        {photos.map((photo, index) => (
          <button
            key={photo.src}
            type="button"
            aria-label={`Show photo ${index + 1}`}
            aria-current={index === active ? "true" : undefined}
            disabled={!ready[photo.src]}
            onClick={() => { setPlayed(true); setActive(index); }}
            className={styles.photoDot}
          />
        ))}
        {!reducedMotion && (
          <button
            type="button"
            aria-label={paused ? "Resume photo slideshow" : "Pause photo slideshow"}
            onClick={() => setPaused(!paused)}
            className={styles.photoPlayback}
          >
            {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
          </button>
        )}
      </div>
    </>
  );
}
