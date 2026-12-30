import { samples, inspect, source } from '../src/inspect.mjs';
for (const sample of samples) console.log(sample, JSON.stringify(await inspect(await source({sample}), false)));
