// Google fonts
import "@fontsource/inter";
import "@/assets/css/typography.scss";

// Material design icons
import "@mdi/font/css/materialdesignicons.css";

// Font-awesome
import "@fortawesome/fontawesome-free/css/all.css";

import { createVuetify as createVuetifyInstance } from "vuetify";
import * as components from "vuetify/components";
import * as directives from "vuetify/directives";
import "vuetify/styles";

export function createVuetify() {
  return createVuetifyInstance({
    components,
    directives,
    defaults: {
      VCard: {
        loader: false,
        elevation: 0,
        rounded: 'lg',
        class: 'border'
      },
      VBtn: {
        rounded: 'lg',
      },
      VDataTable: {
        hover: true,
      }
    },
    theme: {
      defaultTheme: "system",
      themes: {
        light: {
          dark: false,
          colors: {
            primary: "#2563eb", // Royal Blue
            secondary: "#1d4ed8", // Blue 700
            accent: "#0369a1", // Sky 700
            info: "#0369a1",
            error: "#dc2626", // Red 600
            success: "#047857", // Emerald 700
            warning: "#b45309", // Amber 700
            background: "#f8fafc",
            surface: "#ffffff",
          },
        },
        dark: {
          dark: true,
          colors: {
            primary: "#3b82f6", // Vibrant Blue
            secondary: "#60a5fa", // Sky Blue
            accent: "#38bdf8", // Electric Cyan Accent (doc match)
            info: "#38bdf8",
            error: "#f87171", // Coral Red 400
            success: "#34d399", // Emerald 400
            warning: "#fbbf24", // Amber 400
            background: "#0a0e17", // Deep Space Navy (doc match)
            surface: "#0f172a", // Slate 900
          },
        },
      },
    },
  });
}
