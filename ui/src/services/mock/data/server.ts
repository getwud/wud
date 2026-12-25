export const mockServer = {
  configuration: {
    port: 3000,
    basepath: "/",
    cors: {
      enabled: false,
      origin: "*",
      methods: "GET,HEAD,PUT,PATCH,POST,DELETE",
    },
    feature: {
      delete: true,
    },
    ui: {
      itemsperpage: 10,
    },
  },
};

export const mockLog = {
  level: "info",
};

export const mockStore = {
  configuration: {
    path: "/wud/store",
  },
};

export const mockAppInfos = {
  name: "wud",
  version:
    import.meta.env?.VUE_APP_VERSION ||
    (typeof process !== "undefined" && process.env?.VUE_APP_VERSION) ||
    "9.0.0",
};

export const mockStrategies = [
  {
    type: "basic",
    name: "Credentials",
  },
];

export const mockUser = {
  id: "user-admin-1",
  username: "homelab-admin",
  role: "admin",
  provider: "local",
  preferences: {
    theme: "light",
  },
};
