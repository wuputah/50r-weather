import { definePlugin } from 'nitro';
import { ensureRokuSchedulerStarted, stopRokuScheduler } from '~/server/rokuScheduler';
import { ensureWeatherPollerStarted, stopWeatherPoller } from '~/server/weatherCache';

export default definePlugin((nitro) => {
  ensureWeatherPollerStarted();
  ensureRokuSchedulerStarted();

  nitro.hooks.hook('close', () => {
    stopWeatherPoller();
    stopRokuScheduler();
  });
});
