import { ShieldCheck } from "lucide-react";
import Image from "next/image";
import type { ReactNode } from "react";
import styles from "./auth-screen.module.css";

export function AuthScreen({ brand, title, children }: { brand: string; title: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[71rem] flex-col justify-center px-3 py-4 sm:px-8 sm:py-10">
      <section
        aria-labelledby="auth-screen-title"
        className="grid overflow-hidden rounded-[1.75rem] border border-border/55 bg-card shadow-xl shadow-slate-950/5 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300 lg:min-h-[34rem] lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]"
      >
        <div className="flex flex-col bg-[#102a3a] px-5 py-4 text-white sm:px-7 lg:px-8 lg:py-8">
          <div className="flex items-center gap-2.5">
            <Image
              src="/favicon-48x48.png"
              alt=""
              width={32}
              height={32}
              unoptimized
              className="rounded-lg bg-white/90 p-0.5"
            />
            <span className="text-[1.0625rem] font-semibold tracking-tight">{brand}</span>
          </div>
          <div aria-hidden="true" className="hidden flex-1 items-center justify-center lg:flex">
            <div className={styles.board}>
              <div className={styles.across} />
              <div className={styles.down} />
              <div className={styles.activeCell}>
                <ShieldCheck className="size-[57%]" />
              </div>
            </div>
          </div>
        </div>
        <div className="flex min-w-0 items-center justify-center px-5 py-8 sm:p-10 lg:py-12">
          <div className="w-full min-w-0 max-w-[39rem]">
            <h1
              id="auth-screen-title"
              className="mb-7 max-w-[22ch] text-balance text-3xl leading-[1.12] font-semibold tracking-tight sm:mb-8 sm:text-[2.5rem]"
            >
              {title}
            </h1>
            {children}
          </div>
        </div>
      </section>
    </div>
  );
}
