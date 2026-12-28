import { compile, fly } from './helper.mjs'; import { WEATHER_PRESETS as W } from '../js/world.js'; import fs from 'fs';
const src=fs.readFileSync(process.argv[2],'utf8');
try{const w=await compile(src);for(let seed=1;seed<=4;seed++){const {sim}=await fly(w,{job:'gusts',weather:W.gusty,seconds:130,seed});console.log(sim.outcome,sim.events.slice(-3))}}catch(e){console.log(String(e.message??e).slice(0,2500))}process.exit()
