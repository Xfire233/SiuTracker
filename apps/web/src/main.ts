import { registerSW } from 'virtual:pwa-register';
import { mount } from 'svelte';
import { installAndroidOverrides, isAndroidNative } from './lib/androidBridge';
import './m3e';
import './styles/app.css';
import App from './App.svelte';

installAndroidOverrides();

if (!isAndroidNative() && 'serviceWorker' in navigator) {
  registerSW({ immediate: true });
}
mount(App, {
  target: document.getElementById('app')!,
});
