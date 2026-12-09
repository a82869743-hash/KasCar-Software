import colors from 'tailwindcss/colors';

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // ─── Brand swap: all blue-family utilities render in orange ───
        blue: colors.orange,
        indigo: colors.orange,
        sky: colors.orange,
        cyan: colors.orange,
        // ─── Primary Orange System ───
        "primary": "#EA580C",
        "primary-light": "#F97316",
        "primary-dark": "#9A3412",
        "primary-50": "#FFF7ED",
        "primary-100": "#FFEDD5",
        "primary-200": "#FED7AA",
        "primary-300": "#FDBA74",
        "primary-400": "#FB923C",
        "primary-500": "#F97316",
        "primary-600": "#EA580C",
        "primary-700": "#9A3412",
        "primary-800": "#7C2D12",
        "primary-900": "#431407",
        "on-primary": "#ffffff",

        // ─── Accent Orange System ───
        "accent": "#F97316",
        "accent-light": "#FDBA74",
        "accent-dark": "#EA580C",

        // ─── Surface / Background ───
        "background": "var(--bg-background)",
        "surface": "var(--bg-surface)",
        "surface-card": "var(--bg-surface-card)",
        "surface-hover": "var(--bg-surface-hover)",
        "surface-muted": "var(--bg-surface-muted)",
        "surface-elevated": "var(--bg-surface-elevated)",

        // ─── Text Colors ───
        "on-surface": "var(--text-on-surface)",
        "on-surface-variant": "var(--text-on-surface-variant)",
        "on-surface-muted": "var(--text-on-surface-muted)",

        // ─── Status Colors ───
        "status-rfe": "#F59E0B",
        "status-estimation": "#8B5CF6",
        "status-spares": "#F97316",
        "status-wip": "#FB923C",
        "status-ready": "#10B981",
        "status-delivered": "#F97316",
        "status-invoiced": "#6366F1",

        // ─── Semantic Colors ───
        "success": "#10B981",
        "success-light": "#D1FAE5",
        "warning": "#F59E0B",
        "warning-light": "#FEF3C7",
        "error": "#EF4444",
        "error-light": "#FEE2E2",
        "info": "#FB923C",
        "info-light": "#FFEDD5",

        // ─── Card Gradient Stops ───
        "grad-blue-from": "#EA580C",
        "grad-blue-to": "#FB923C",
        "grad-cyan-from": "#EA580C",
        "grad-cyan-to": "#FDBA74",
        "grad-purple-from": "#7C3AED",
        "grad-purple-to": "#A78BFA",
        "grad-green-from": "#059669",
        "grad-green-to": "#34D399",
        "grad-orange-from": "#EA580C",
        "grad-orange-to": "#FB923C",

        // ─── Dark Mode ───
        "dark-bg": "#0A0A0A",
        "dark-surface": "#141414",
        "dark-card": "#1C1C1C",
        "dark-border": "#1E293B",
        "dark-text": "#E2E8F0",
        "dark-muted": "#94A3B8",
        "neon-blue": "#FDBA74",
      },
      fontFamily: {
        "headline": ["Manrope", "sans-serif"],
        "body": ["Inter", "sans-serif"],
        "label": ["Inter", "sans-serif"],
        "mono": ["JetBrains Mono", "monospace"],
      },
      borderRadius: {
        "sm": "0.375rem",
        "DEFAULT": "0.5rem",
        "md": "0.625rem",
        "lg": "0.75rem",
        "xl": "1rem",
        "2xl": "1.25rem",
        "3xl": "1.5rem",
      },
      boxShadow: {
        "glass": "0 8px 32px rgba(234, 88, 12, 0.08)",
        "card": "0 4px 16px rgba(0, 0, 0, 0.04), 0 1px 3px rgba(0, 0, 0, 0.02)",
        "card-hover": "0 12px 40px rgba(234, 88, 12, 0.12), 0 4px 12px rgba(0, 0, 0, 0.04)",
        "metric": "0 8px 24px rgba(234, 88, 12, 0.15)",
        "sidebar": "4px 0 24px rgba(0, 0, 0, 0.06)",
        "modal": "0 24px 48px rgba(0, 0, 0, 0.12)",
        "button": "0 4px 14px rgba(234, 88, 12, 0.25)",
        "button-hover": "0 6px 20px rgba(234, 88, 12, 0.35)",
        "inner-glow": "inset 0 1px 0 rgba(255, 255, 255, 0.1)",
      },
      backdropBlur: {
        "glass": "16px",
        "heavy": "24px",
      },
      animation: {
        "fade-in": "fadeIn 0.4s ease-out",
        "fade-up": "fadeUp 0.5s ease-out",
        "slide-in-left": "slideInLeft 0.3s ease-out",
        "slide-in-right": "slideInRight 0.3s ease-out",
        "slide-up": "slideUp 0.3s ease-out",
        "scale-in": "scaleIn 0.2s ease-out",
        "pulse-glow": "pulseGlow 2s ease-in-out infinite",
        "shimmer": "shimmer 1.5s ease-in-out infinite",
        "float": "float 3s ease-in-out infinite",
        "card-lift": "cardLift 0.3s ease-out forwards",
        "ripple": "ripple 0.6s ease-out",
        "count-up": "countUp 0.8s ease-out",
        "spin-slow": "spin 3s linear infinite",
      },
      keyframes: {
        fadeIn: {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
        fadeUp: {
          "0%": { opacity: "0", transform: "translateY(16px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        slideInLeft: {
          "0%": { opacity: "0", transform: "translateX(-24px)" },
          "100%": { opacity: "1", transform: "translateX(0)" },
        },
        slideInRight: {
          "0%": { opacity: "0", transform: "translateX(24px)" },
          "100%": { opacity: "1", transform: "translateX(0)" },
        },
        slideUp: {
          "0%": { opacity: "0", transform: "translateY(12px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        scaleIn: {
          "0%": { opacity: "0", transform: "scale(0.95)" },
          "100%": { opacity: "1", transform: "scale(1)" },
        },
        pulseGlow: {
          "0%, 100%": { boxShadow: "0 0 0 0 rgba(234, 88, 12, 0.2)" },
          "50%": { boxShadow: "0 0 20px 4px rgba(234, 88, 12, 0.15)" },
        },
        shimmer: {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
        float: {
          "0%, 100%": { transform: "translateY(0)" },
          "50%": { transform: "translateY(-6px)" },
        },
        cardLift: {
          "0%": { transform: "translateY(0)", boxShadow: "0 4px 16px rgba(0,0,0,0.04)" },
          "100%": { transform: "translateY(-4px)", boxShadow: "0 12px 40px rgba(234, 88, 12,0.12)" },
        },
        ripple: {
          "0%": { transform: "scale(0)", opacity: "0.5" },
          "100%": { transform: "scale(4)", opacity: "0" },
        },
        countUp: {
          "0%": { opacity: "0", transform: "translateY(8px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
      },
      transitionTimingFunction: {
        "spring": "cubic-bezier(0.34, 1.56, 0.64, 1)",
      },
    },
  },
  plugins: [
    require('@tailwindcss/forms'),
    require('@tailwindcss/container-queries'),
  ],
}
