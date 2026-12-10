import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

export default {
  preprocess: vitePreprocess(),
  compilerOptions: {
    warningFilter: (warning) =>
      !(
        (warning.code === 'a11y_click_events_have_key_events' ||
          warning.code === 'a11y_no_static_element_interactions') &&
        warning.message.includes('<m3e-')
      ),
  },
};
