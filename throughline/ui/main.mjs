// The one door between Codeflow's page and Throughline: index.html only uses what is put on `window.Throughline`.

import { Panel } from "./panel.mjs";
import { forget } from "./saved.mjs";
import * as store from "./store.mjs";
import { View } from "./view.mjs";

const { load, save, restore, clear, openSource } = store;
window.Throughline = { View, Panel, load, save, restore, forget, clear, openSource };
window.dispatchEvent(new Event("throughline-ready"));
