import { registerSW } from 'virtual:pwa-register';
import { mount } from 'svelte';
import './m3e';
import './styles/app.css';
import App from './App.svelte';

if ('serviceWorker' in navigator) {
  registerSW({ immediate: true });
}

mount(App, {
  target: document.getElementById('app')!,
});
