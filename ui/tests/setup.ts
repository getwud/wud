import { config } from '@vue/test-utils';
import { createVuetify } from 'vuetify';

// Reset shared current-user state after each test using a dynamic import so
// test-file vi.mock('@/services/auth', ...) declarations are applied first.
afterEach(async () => {
  const { resetCurrentUserState } = await import('@/composables/useCurrentUser');
  resetCurrentUserState();
});

// JSDOM's built-in matchMedia does not react to window.innerWidth changes.
// Vuetify 4's useDisplay/useBreakpoints evaluates `(min-width: Xpx)` via
// window.matchMedia, so keep matchMedia synchronized with window.innerWidth.
if (typeof window !== 'undefined') {
  window.matchMedia = ((query: string): MediaQueryList => {
    const minWidthMatch = query.match(/\(min-width:\s*(\d+(?:\.\d+)?)px\)/);
    const maxWidthMatch = query.match(/\(max-width:\s*(\d+(?:\.\d+)?)px\)/);
    let matches = false;
    if (minWidthMatch) {
      matches = window.innerWidth >= Number(minWidthMatch[1]);
    } else if (maxWidthMatch) {
      matches = window.innerWidth <= Number(maxWidthMatch[1]);
    }
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    };
  }) as typeof window.matchMedia;
}

// Create a Vuetify instance for testing
const vuetify = createVuetify({
  theme: {
    defaultTheme: 'light'
  }
});

// Mock global properties
const mockEventBus = {
  emit: vi.fn(),
  on: vi.fn(),
  off: vi.fn()
};

const mockFilters = {
  date: vi.fn((date) => new Date(date).toLocaleDateString()),
  dateTime: vi.fn((date) => new Date(date).toLocaleString()),
  short: vi.fn((str, length) => str?.substring(0, length) + '...')
};

// Mock router
const mockRouter = {
  push: vi.fn(),
  replace: vi.fn(),
  go: vi.fn(),
  back: vi.fn(),
  forward: vi.fn()
};

// Global test configuration
config.global.mocks = {
  $eventBus: mockEventBus,
  $filters: mockFilters,
  $serverConfig: {
    feature: {
      delete: true
    }
  },
  $router: mockRouter,
  $route: {
    name: 'test',
    path: '/test',
    query: {},
    params: {}
  },
  $vuetify: {
    theme: {
      current: {
        dark: false
      }
    },
    display: {
      xs: false,
      sm: false,
      md: true,
      lg: false,
      xl: false,
      xxl: false,
      smAndUp: true,
      mdAndUp: true,
      lgAndUp: false,
      xlAndUp: false,
      smAndDown: false,
      mdAndDown: true,
      lgAndDown: true,
      xlAndDown: true
    }
  }
};

// Mock fetch globally
global.fetch = vi.fn(() =>
  Promise.resolve({
    ok: false,
    status: 404,
    json: async () => [],
    text: async () => '',
  } as Response),
);


// Mock Vuetify components with templates
config.global.stubs = {
  'v-img': { template: '<div class="v-img"><slot /></div>' },
  'v-avatar': { template: '<div class="v-avatar"><slot /></div>' },
  'v-app': { template: '<div class="v-app"><slot /></div>' },
  'v-main': { template: '<div class="v-main"><slot /></div>' },
  'v-container': { template: '<div class="v-container"><slot /></div>' },
  'v-row': { template: '<div class="v-row"><slot /></div>' },
  'v-col': { template: '<div class="v-col"><slot /></div>' },
  'v-card': { template: '<div class="v-card"><slot /></div>' },
  'v-card-title': { template: '<div class="v-card-title"><slot /></div>' },
  'v-card-subtitle': { template: '<div class="v-card-subtitle"><slot /></div>' },
  'v-card-text': { template: '<div class="v-card-text"><slot /></div>' },
  'v-card-actions': { template: '<div class="v-card-actions"><slot /></div>' },
  'v-btn': { 
    template: '<button class="v-btn" :to="to" :disabled="disabled" :type="type" @click="$emit(\'click\')"><slot /></button>', 
    props: ['disabled', 'type', 'to', 'color'],
    emits: ['click'],
    name: 'v-btn'
  },
  'v-icon': { template: '<i class="v-icon"><slot /></i>' },
  'v-chip': { template: '<span class="v-chip"><slot /></span>' },
  'v-select': { 
    template: '<select class="v-select" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in items" :key="item.value" :value="item.value">{{ item.title }}</option></select>', 
    props: ['modelValue', 'items'],
    emits: ['update:modelValue']
  },
  'v-autocomplete': { 
    template: '<input class="v-autocomplete" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />', 
    props: ['modelValue'],
    emits: ['update:modelValue']
  },
  'v-switch': { 
    template: '<input type="checkbox" class="v-switch" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />', 
    props: ['modelValue'],
    emits: ['update:modelValue']
  },
  'v-text-field': { 
    template: '<input class="v-text-field" :type="type" :autocomplete="autocomplete" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />', 
    props: ['type', 'autocomplete', 'modelValue'],
    emits: ['update:modelValue']
  },
  'v-snackbar': { 
    template: '<div class="v-snackbar" :data-color="color" :data-location="location" v-if="modelValue"><slot />{{ text }}<slot name="actions" /><button v-if="$slots.action || closable" data-testid="close-button" @click="$emit(\'update:modelValue\', false)">Close</button></div>', 
    props: ['modelValue', 'timeout', 'color', 'text', 'closable', 'location'],
    emits: ['update:modelValue']
  },
  'v-tabs': { template: '<div class="v-tabs"><slot /></div>' },
  'v-tab': { template: '<button class="v-tab"><slot /></button>' },
  'v-window': { template: '<div class="v-window"><slot /></div>' },
  'v-window-item': { template: '<div class="v-window-item"><slot /></div>' },
  'v-dialog': { template: '<div class="v-dialog"><slot /></div>' },
  'v-divider': { template: '<div class="v-divider"></div>' },
  'v-spacer': { template: '<div class="v-spacer"></div>' },
  'v-tooltip': { template: '<div class="v-tooltip"><slot /></div>' },
  'v-form': { template: '<form class="v-form" @keyup.enter="() => {}"><slot /></form>' },
  'v-list': { template: '<div class="v-list"><slot /></div>' },
  'v-list-item': { template: '<div class="v-list-item"><slot /></div>' },
  'v-alert': { template: '<div class="v-alert"><slot /></div>' },
  'v-data-table': { 
    template: '<div class="v-data-table"><slot name="top" /><slot /><slot name="body" /><slot name="bottom" /></div>', 
    props: ['headers', 'items', 'itemValue', 'groupBy', 'hover', 'search'],
    name: 'v-data-table'
  },
  'v-list-item-title': { template: '<div class="v-list-item-title"><slot /></div>' },
  'v-list-item-subtitle': { template: '<div class="v-list-item-subtitle"><slot /></div>' },
  'v-toolbar-title': { template: '<div class="v-toolbar-title"><slot /></div>' },
  'v-app-bar': { template: '<div class="v-app-bar"><slot /></div>' },
  'v-app-bar-nav-icon': { template: '<button class="v-app-bar-nav-icon" @click="$emit(\'click\')"><slot /></button>', emits: ['click'] },
  'v-navigation-drawer': { template: '<div class="v-navigation-drawer"><slot /></div>' },
  'v-toolbar': { template: '<div class="v-toolbar"><slot /></div>' },
  'v-footer': { template: '<footer class="v-footer"><slot /></footer>' },
  'v-menu': { template: '<div class="v-menu"><slot name="activator" :props="{}" /><slot /></div>' },
  'container-filter': {  
    template: '<div class="container-filter">Watcher Registry Update kind Group by label</div>',
    name: 'container-filter'
  },
  'container-image': { template: '<div class="container-image"><slot /></div>' },
  'container-detail': { template: '<div class="container-detail"><slot /></div>' },
  'container-update': { template: '<div class="container-update"><slot /></div>' },
  'container-triggers': { template: '<div class="container-triggers"><slot /></div>' },
  'IconRenderer': { template: '<div class="icon-renderer"><slot /></div>' }
};

// Global plugins
config.global.plugins = [vuetify];

// Mock display composable and Vue Router
config.global.provide = {
  'Symbol(vuetify:display)': {
    xs: false,
    sm: false,
    md: true,
    lg: false,
    xl: false,
    xxl: false,
    smAndUp: true,
    mdAndUp: true,
    lgAndUp: false,
    xlAndUp: false,
    smAndDown: false,
    mdAndDown: true,
    lgAndDown: true,
    xlAndDown: true
  },
  'Symbol(route location)': {
    name: 'test',
    path: '/test',
    query: {},
    params: {}
  },
  'Symbol(router)': {
    push: vi.fn(),
    replace: vi.fn(),
    go: vi.fn(),
    back: vi.fn(),
    forward: vi.fn()
  }
};
// Mock EventSource for JSDOM
class MockEventSource {
    onmessage: any = null;
    onopen: any = null;
    onerror: any = null;
    constructor(public url: string) {
        setTimeout(() => {
            if (this.onopen) this.onopen();
        }, 10);
    }
    close() {}
}
global.EventSource = MockEventSource as any;
