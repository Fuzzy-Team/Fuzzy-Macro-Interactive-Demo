(function () {
  if (window.eel) return;

  const STORAGE_KEY = "fuzzy_gui_static_state_v1";
  // The macro's own defaults and lists, written by demo/sync.py.
  const DATA = window.MACRO_DATA;
  const NOT_IN_DEMO = "Not available in the website demo.";

  // In-memory cache to avoid repeated localStorage JSON parsing
  let stateCache = null;
  let saveTimer = null;
  const SAVE_DEBOUNCE_MS = 50;

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function defaultFieldSettings(fieldName) {
    return deepClone(DATA.fields[fieldName] || DATA.fields.sunflower);
  }

  function defaultProfileSettings() {
    return deepClone(DATA.profile);
  }

  function defaultState() {
    return {
      general: {
        ...deepClone(DATA.general),
        gui_theme: localStorage.getItem("gui_theme") || DATA.general.gui_theme,
      },
      currentProfile: "Default",
      profiles: {
        Default: defaultProfileSettings(),
      },
      fieldsData: deepClone(DATA.fields),
      importedPatterns: [],
      runState: 3,
      recentLogs: [],
      manualPlanterData: {
        planters: [],
      },
      autoPlanterData: {
        gather: false,
        planters: [],
      },
      fuzzyAITokenRankings: {},
    };
  }

  function loadState() {
    if (stateCache) return stateCache;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      stateCache = {
        ...defaultState(),
        ...(parsed || {}),
        general: { ...defaultState().general, ...((parsed && parsed.general) || {}) },
        profiles: (parsed && parsed.profiles) || { Default: defaultProfileSettings() },
        fieldsData: { ...deepClone(DATA.fields), ...((parsed && parsed.fieldsData) || {}) },
        fuzzyAITokenRankings: {
          ...(defaultState().fuzzyAITokenRankings || {}),
          ...((parsed && parsed.fuzzyAITokenRankings) || {}),
        },
      };
      // settings added since the visitor's last visit
      for (const name of Object.keys(stateCache.profiles)) {
        stateCache.profiles[name] = { ...defaultProfileSettings(), ...stateCache.profiles[name] };
      }
      return stateCache;
    } catch (err) {
      stateCache = defaultState();
      return stateCache;
    }
  }

  function saveState(state, immediate) {
    // update cache
    stateCache = state;
    if (state.general && state.general.gui_theme) {
      try {
        localStorage.setItem("gui_theme", state.general.gui_theme);
      } catch (e) {
        // ignore storage failures
      }
    }

    const writeNow = () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stateCache));
      } catch (e) {
        // ignore storage failures
      }
    };

    if (immediate) {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      writeNow();
      return;
    }

    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      writeNow();
      saveTimer = null;
    }, SAVE_DEBOUNCE_MS);
  }

  // If another tab modifies storage, invalidate cache so next read reloads
  window.addEventListener && window.addEventListener("storage", (e) => {
    if (e && e.key === STORAGE_KEY) {
      stateCache = null;
    }
  });

  function getCurrentProfile(state) {
    const current = state.currentProfile || "Default";
    if (!state.profiles[current]) {
      state.profiles[current] = defaultProfileSettings();
    }
    return state.profiles[current];
  }

  function method(handler) {
    return function (...args) {
      const promise = Promise.resolve().then(() => handler(...args));
      const callable = () => promise;
      callable.then = promise.then.bind(promise);
      callable.catch = promise.catch.bind(promise);
      callable.finally = promise.finally.bind(promise);
      return callable;
    };
  }

  function normalizePatternName(name) {
    const clean = (name || "").replace(/\.[^/.]+$/, "").trim();
    return clean || "pattern";
  }

  const exposed = {};

  function getPatternList() {
    const imported = loadState().importedPatterns.map((name) => ({
      name,
      label: name,
      value: name,
      type: "py",
      ai_backed: false,
      requires_models: false,
      description: "",
      supported_fields: null,
    }));
    return [...deepClone(DATA.patterns), ...imported].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }

  // Each gather-list slot keeps its own settings over the field's defaults.
  function gatherSlot(profile, index) {
    if (!Number.isInteger(index) || index < 0 || index >= (profile.fields || []).length) {
      throw new Error(`Gather field ${Number.isInteger(index) ? index + 1 : index} no longer exists`);
    }
    if (!Array.isArray(profile.fields_settings)) profile.fields_settings = [];
    while (profile.fields_settings.length < profile.fields.length) profile.fields_settings.push({});
    return profile.fields_settings[index] || {};
  }

  // Moves a gather-list entry, or removes it when there is nowhere to move it to.
  function rearrangeGatherEntries(index, to) {
    const state = loadState();
    const profile = getCurrentProfile(state);
    gatherSlot(profile, index);
    for (const key of ["fields", "fields_enabled", "fields_settings", "fields_remembered"]) {
      if (!Array.isArray(profile[key])) continue;
      const [entry] = profile[key].splice(index, 1);
      if (to !== undefined) profile[key].splice(to, 0, entry);
    }
    saveState(state);
    return profile.fields.length;
  }

  function tokenRankingDefaults(color) {
    return deepClone(DATA.tokenPresets[color] || DATA.tokenRanking);
  }

  function saveFieldOrEntry(fieldName, entryIndex, settings) {
    const state = loadState();
    const key = String(fieldName || "").toLowerCase();
    const saved = { ...defaultFieldSettings(key), ...settings };
    if (Number.isInteger(entryIndex)) {
      const profile = getCurrentProfile(state);
      gatherSlot(profile, entryIndex);
      profile.fields[entryIndex] = key;
      profile.fields_settings[entryIndex] = saved;
    } else {
      state.fieldsData[key] = saved;
    }
    saveState(state);
  }

  // Alarms count down in the page and stop when it closes: id -> {remaining, deadline, alerting}
  const alarmClocks = {};

  function savedAlarms() {
    const alarms = getCurrentProfile(loadState()).alarms;
    return Array.isArray(alarms) ? alarms : [];
  }

  function startAlarmClock(id) {
    const alarm = savedAlarms().find((entry) => entry.id === id);
    if (!alarm) return { ok: false, message: "Alarm not found." };
    const clock = (alarmClocks[id] = alarmClocks[id] || { remaining: alarm.duration, deadline: null, alerting: false });
    if (clock.deadline === null) {
      clock.deadline = Date.now() + (clock.remaining > 0 ? clock.remaining : alarm.duration) * 1000;
    }
    return { ok: true };
  }

  function alarmStatus(alarm) {
    const clock = alarmClocks[alarm.id];
    if (!clock) return { id: alarm.id, remaining: alarm.duration, running: false, alerting: false };
    if (clock.deadline !== null) {
      clock.remaining = Math.max(0, (clock.deadline - Date.now()) / 1000);
      if (clock.remaining === 0) {
        clock.alerting = alarm.alert !== "off";
        clock.deadline = alarm.repeat ? Date.now() + alarm.duration * 1000 : null;
      }
    }
    return { id: alarm.id, remaining: clock.remaining, running: clock.deadline !== null, alerting: clock.alerting };
  }

  // Set times as the macro reads them: "8:00, 8:30pm, 9 PM"
  function readTimes(text) {
    const tidy = String(text || "")
      .toLowerCase()
      .replace(/(?<![a-z])([ap])(?:\.\s*|\s+)m(?![a-z])\.?/g, "$1m")
      .replace(/(\d)\s+([ap]m)(?![a-z])/g, "$1$2")
      .replace(/([ap]m)(?=\d)/g, "$1 ")
      .replace(/(?<=[\dm])\s*-\s*/g, " ");
    const times = new Set();
    const unread = [];
    for (const raw of tidy.split(/[\s,;/&]+/)) {
      const part = raw.replace(/\.+$/, "");
      if (["", "-", "and", "at", "to"].includes(part)) continue;
      const match = /^(\d{1,2})(?:[:.](\d{2}))?([ap]m)?$/.exec(part);
      if (match) {
        const [, hourText, minute, half] = match;
        let hour = Number(hourText);
        if (half) hour = hour >= 1 && hour <= 12 ? (hour % 12) + (half === "pm" ? 12 : 0) : 24;
        if ((minute || half) && hour < 24 && Number(minute || 0) < 60) {
          times.add(hour * 60 + Number(minute || 0));
          continue;
        }
      }
      unread.push(part);
    }
    return {
      times: [...times].sort((a, b) => a - b).map((time) => `${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`),
      unread,
    };
  }

  const SSA_ROLLER_STATUS = {
    running: false,
    state: "idle",
    message: "Demo mode",
    rolls: 0,
    honey_spent_b: 0,
    last_detected_text: "None",
  };
  const SERVER_LIST = {
    servers: [],
    hasMore: false,
    loading: false,
    error: "The website demo can't list servers",
    retryIn: 0,
    age: null,
    hopping: false,
    paused: false,
    macroRunning: false,
    progress: "",
  };
  const NO_DIAGNOSTICS = { running: false, finishing: false, remaining: 0, report: "" };

  window.eel = {
    expose(fn, name) {
      const key = name || (fn && fn.name);
      if (key) exposed[key] = fn;
      return true;
    },

    loadSettings: method(() => {
      const state = loadState();
      return deepClone(getCurrentProfile(state));
    }),

    loadAllSettings: method(() => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      return deepClone({ ...state.general, ...profile });
    }),

    saveProfileSetting: method((id, value) => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      profile[id] = value;
      saveState(state);
      return true;
    }),

    saveGeneralSetting: method((id, value) => {
      const state = loadState();
      state.general[id] = value;
      if (id === "gui_theme") state.general.gui_theme = value;
      const profile = getCurrentProfile(state);
      if (id === "macro_mode") profile.macro_mode = value;
      saveState(state);
      return true;
    }),

    saveDictProfileSettings: method((data) => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      Object.assign(profile, data || {});
      saveState(state);
      return true;
    }),

    saveField: method((fieldName, fieldData) => {
      const state = loadState();
      const key = String(fieldName || "").toLowerCase();
      state.fieldsData[key] = { ...defaultFieldSettings(key), ...(fieldData || {}) };
      saveState(state);
      return true;
    }),

    loadFields: method(() => {
      const state = loadState();
      return deepClone(state.fieldsData);
    }),

    getPatterns: method(() => getPatternList()),

    getDefaultPatterns: method(() => deepClone(DATA.patterns)),

    importPatterns: method((patterns) => {
      const state = loadState();
      const saved = [];
      const errors = [];
      const incoming = Array.isArray(patterns) ? patterns : [];
      incoming.forEach((item) => {
        try {
          const name = normalizePatternName(item && item.name);
          if (!getPatternList().some((pattern) => pattern.name === name)) {
            state.importedPatterns.push(name);
          }
          saved.push(name);
        } catch (err) {
          errors.push(String(item && item.name ? item.name : "unknown"));
        }
      });
      saveState(state);
      return { saved, errors };
    }),

    // With an entry index these work on that gather-list entry instead of the field.
    resetFieldToDefault: method((fieldName, entryIndex) => {
      saveFieldOrEntry(fieldName, entryIndex, {});
      return true;
    }),

    exportFieldSettings: method((fieldName, entryIndex) => {
      const state = loadState();
      const key = String(fieldName || "").toLowerCase();
      const own = Number.isInteger(entryIndex) ? gatherSlot(getCurrentProfile(state), entryIndex) : {};
      const payload = {
        metadata: {
          macro_version: "static-demo",
          export_date: new Date().toISOString(),
          field_name: key,
        },
        settings: { ...(state.fieldsData[key] || defaultFieldSettings(key)), ...own },
      };
      return JSON.stringify(payload, null, 2);
    }),

    importFieldSettings: method((fieldName, jsonText, entryIndex) => {
      try {
        const parsed = JSON.parse(jsonText);
        saveFieldOrEntry(fieldName, entryIndex, parsed.settings || parsed);
        return {
          success: true,
          imported_from_field: parsed.metadata && parsed.metadata.field_name,
          macro_version: parsed.metadata && parsed.metadata.macro_version,
          missing_patterns: [],
        };
      } catch (err) {
        return { success: false };
      }
    }),

    clearBlender: method(() => true),
    clearAFB: method(() => true),
    clearManualPlanters: method(() => {
      const state = loadState();
      state.manualPlanterData = defaultState().manualPlanterData;
      saveState(state);
      return true;
    }),
    clearAutoPlanters: method(() => {
      const state = loadState();
      state.autoPlanterData.planters = [];
      saveState(state);
      return true;
    }),
    resetManualPlanterTimer: method(() => true),
    resetAutoPlanterTimer: method(() => true),

    getAutoUpdateCheckDisabled: method(() => true),
    checkForUpdates: method(() => ({ available: false })),
    disableAutoUpdateCheck: method(() => true),

    getModelStatus: method(() => ({
      models: [
        { name: "token_detection_standard.mlmodelc", installed: true, size_bytes: 0 },
        { name: "blooms-and-petals-standard.mlmodelc", installed: true, size_bytes: 0 },
        { name: "sprinkler_detection_standard.mlmodelc", installed: true, size_bytes: 0 },
        { name: "token_detection_small.mlmodelc", installed: true, size_bytes: 0 },
        { name: "loot_detection_small.mlmodelc", installed: true, size_bytes: 0 },
        { name: "token_detection_mini.mlmodelc", installed: true, size_bytes: 0 },
        { name: "loot_detection_mini.mlmodelc", installed: true, size_bytes: 0 },
        { name: "Blooms-and-petals-mini.mlmodelc", installed: true, size_bytes: 0 },
        { name: "Blooms-and-petals-light.mlmodelc", installed: true, size_bytes: 0 },
      ],
    })),
    downloadMissingModels: method(() => ({
      ok: true,
      message: "Models are mocked as installed in the website demo.",
    })),
    resetTaskPrioritiesToDefault: method(() => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      profile.task_priority_order = deepClone(DATA.profile.task_priority_order);
      saveState(state, true);
      return true;
    }),

    // A ranking is kept per field and hive colour.
    saveFuzzyAITokenRanking: method((fieldName, data, color = "all") => {
      const state = loadState();
      const key = `${String(fieldName || "").toLowerCase()}|${color}`;
      state.fuzzyAITokenRankings[key] = { ...tokenRankingDefaults(color), ...(data || {}) };
      saveState(state);
      return deepClone(state.fuzzyAITokenRankings[key]);
    }),
    loadFuzzyAITokenRanking: method((fieldName, color = "all") => {
      const saved = loadState().fuzzyAITokenRankings[`${String(fieldName || "").toLowerCase()}|${color}`];
      return deepClone(saved || tokenRankingDefaults(color));
    }),
    getFuzzyAITokenPreset: method((color) => deepClone(DATA.tokenPresets[color])),
    getTokenHiveColors: method(() => deepClone(DATA.tokenHiveColors)),

    exportPlanterSettings: method(() => {
      const state = loadState();
      const payload = {
        metadata: {
          macro_version: "static-demo",
          export_date: new Date().toISOString(),
        },
        settings: {
          manual: deepClone(state.manualPlanterData),
          auto: deepClone(state.autoPlanterData),
        },
      };
      return JSON.stringify(payload, null, 2);
    }),
    importPlanterSettings: method((jsonText) => {
      try {
        const parsed = JSON.parse(jsonText);
        const settings = parsed.settings || parsed;
        const state = loadState();
        if (settings.manual) {
          state.manualPlanterData = {
            ...defaultState().manualPlanterData,
            ...settings.manual,
          };
        }
        if (settings.auto) {
          state.autoPlanterData = {
            ...defaultState().autoPlanterData,
            ...settings.auto,
          };
        }
        saveState(state, true);
        return {
          success: true,
          macro_version: (parsed.metadata && parsed.metadata.macro_version) || "static-demo",
          imported_settings_count: Object.keys(settings).length || 1,
        };
      } catch (err) {
        return { success: false };
      }
    }),

    getAutoClickerStatus: method(() => ({
      running: false,
      message: "Demo mode — controls disabled",
    })),
    syncToolSession: method(() => ({
      status: {
        auto_clicker: { running: false, message: "Demo mode" },
        auto_gifted_basic_bee: {
          running: false,
          state: "idle",
          message: "Demo mode",
          bee_slot_x: null,
          bee_slot_y: null,
          basic_eggs_used: 0,
          royal_jellies_used: 0,
          rolls: 0,
          last_detected_text: "None",
        },
        ssa_roller: { ...SSA_ROLLER_STATUS },
        hotbar_buff: {
          running: false,
          state: "idle",
          message: "Demo mode",
          last_slot: null,
        },
      },
    })),
    startAutoClickerTool: method(() => ({ message: NOT_IN_DEMO })),
    stopAutoClickerTool: method(() => ({ message: "Stopped" })),
    getAutoGiftedBasicBeeStatus: method(() => ({
      running: false,
      state: "idle",
      message: "Demo mode",
      bee_slot_x: null,
      bee_slot_y: null,
      basic_eggs_used: 0,
      royal_jellies_used: 0,
      rolls: 0,
      last_detected_text: "None",
    })),
    startAutoGiftedBasicBeeTool: method(() => ({ message: NOT_IN_DEMO })),
    stopAutoGiftedBasicBeeTool: method(() => ({ message: "Stopped" })),
    getHotbarBuffStatus: method(() => ({
      running: false,
      state: "idle",
      message: "Demo mode",
      last_slot: null,
    })),
    startHotbarBuffTool: method(() => ({ message: NOT_IN_DEMO })),
    stopHotbarBuffTool: method(() => ({ message: "Stopped" })),

    getManualPlanterData: method(() => deepClone(loadState().manualPlanterData)),
    getAutoPlanterData: method(() => deepClone(loadState().autoPlanterData)),
    setAutoPlanterGather: method((value) => {
      const state = loadState();
      state.autoPlanterData.gather = !!value;
      saveState(state);
      return true;
    }),

    listProfiles: method(() => Object.keys(loadState().profiles || {})),
    getCurrentProfile: method(() => loadState().currentProfile || "Default"),
    switchProfile: method((profileName) => {
      const state = loadState();
      if (!state.profiles[profileName]) {
        return [false, `Profile '${profileName}' does not exist.`];
      }
      state.currentProfile = profileName;
      saveState(state);
      return [true, `Switched to '${profileName}'.`];
    }),
    createProfile: method((profileName) => {
      const state = loadState();
      const name = String(profileName || "").trim();
      if (!name) return [false, "Profile name is required."];
      if (state.profiles[name]) return [false, "Profile already exists."];
      state.profiles[name] = deepClone(defaultProfileSettings());
      saveState(state);
      return [true, `Created profile '${name}'.`];
    }),
    deleteProfile: method((profileName) => {
      const state = loadState();
      if (!state.profiles[profileName]) return [false, "Profile not found."];
      if (Object.keys(state.profiles).length <= 1) {
        return [false, "Cannot delete the last profile."];
      }
      delete state.profiles[profileName];
      if (state.currentProfile === profileName) {
        state.currentProfile = Object.keys(state.profiles)[0];
      }
      saveState(state);
      return [true, `Deleted profile '${profileName}'.`];
    }),
    duplicateProfile: method((sourceName, newName) => {
      const state = loadState();
      const target = String(newName || "").trim();
      if (!state.profiles[sourceName]) return [false, "Source profile not found."];
      if (!target) return [false, "New profile name is required."];
      if (state.profiles[target]) return [false, "Profile already exists."];
      state.profiles[target] = deepClone(state.profiles[sourceName]);
      saveState(state);
      return [true, `Duplicated '${sourceName}' as '${target}'.`];
    }),
    exportProfile: method((profileName) => {
      const state = loadState();
      const profile = state.profiles[profileName];
      if (!profile) return [false, "Profile not found."];
      const content = JSON.stringify({
        metadata: { profile_name: profileName, export_date: new Date().toISOString() },
        settings: profile,
      }, null, 2);
      return [true, content, `${profileName}.json`];
    }),
    importProfileContent: method((content, profileName) => {
      const state = loadState();
      const name = String(profileName || "").trim();
      if (!name) return [false, "Profile name is required."];
      try {
        const parsed = JSON.parse(content);
        const settings = parsed.settings || parsed;
        state.profiles[name] = { ...defaultProfileSettings(), ...(settings || {}) };
        saveState(state);
        return [true, `Imported profile '${name}'.`];
      } catch (err) {
        return [false, "Invalid profile JSON."];
      }
    }),

    getRunState: method(() => Number(loadState().runState || 3)),
    start: method(() => {
      const state = loadState();
      state.runState = 2;
      saveState(state);
      return true;
    }),
    stop: method(() => {
      const state = loadState();
      state.runState = 3;
      saveState(state);
      return true;
    }),
    pause: method(() => {
      const state = loadState();
      state.runState = 6;
      saveState(state);
      return true;
    }),
    resume: method(() => {
      const state = loadState();
      state.runState = 2;
      saveState(state);
      return true;
    }),
    update: method(() => {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch (e) {
        /* ignore */
      }
      stateCache = null;
      if (window.updateProgress) window.updateProgress(40, "Clearing demo settings");
      setTimeout(() => {
        if (window.updateProgress) window.updateProgress(100, "Demo reset");
        setTimeout(() => {
          window.location.reload();
        }, 250);
      }, 350);
      return true;
    }),
    updateFromHash: method(() => false),

    getRecentLogs: method(() => deepClone(loadState().recentLogs || [])),
    clearRecentLogs: method(() => {
      const state = loadState();
      state.recentLogs = [];
      saveState(state);
      return true;
    }),

    exportDebugZip: method(() => [false, "Not available in static demo mode."]),

    applyMacroProfileChange: method((scope, setting, value) => {
      const state = loadState();
      if (scope === "general") {
        state.general[setting] = value;
      } else {
        getCurrentProfile(state)[setting] = value;
      }
      saveState(state);
      return { ok: true };
    }),

    loadGatherEntry: method((index) => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      const own = gatherSlot(profile, index);
      const key = String(profile.fields[index]).toLowerCase();
      const base = state.fieldsData[key] || defaultFieldSettings(key);
      return deepClone({ ...base, ...own });
    }),

    saveGatherEntry: method((index, field, settings) => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      gatherSlot(profile, index);
      profile.fields[index] = field;
      profile.fields_settings[index] = { ...defaultFieldSettings(field), ...(settings || {}) };
      saveState(state);
      return true;
    }),

    setGatherEntryField: method((index, field) => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      gatherSlot(profile, index);
      profile.fields[index] = field;
      profile.fields_settings[index] = {};
      saveState(state);
      return true;
    }),

    // The demo has no pine tree profile store, so a new entry copies the field's settings.
    addGatherEntry: method(() => {
      const state = loadState();
      const profile = getCurrentProfile(state);
      const count = profile.fields.length;
      if (count) gatherSlot(profile, count - 1);
      profile.fields.push("pine tree");
      profile.fields_enabled = [...Array.from({ length: count }, (_, i) => !!(profile.fields_enabled || [])[i]), false];
      profile.fields_settings = [...(profile.fields_settings || []).slice(0, count), defaultFieldSettings("pine tree")];
      saveState(state);
      return count + 1;
    }),
    moveGatherEntry: method((index, field, to) => rearrangeGatherEntries(index, to)),
    removeGatherEntry: method((index) => rearrangeGatherEntries(index)),

    // Nothing runs in the demo, so there are no totals, comparisons or cooldowns to show.
    getSessionSummary: method(() => ({})),
    getPatternResults: method(() => []),
    clearPatternResults: method(() => true),
    getDropCooldowns: method(() => deepClone(DATA.dropCooldowns)),
    setDropCooldowns: method(() => true),
    getBeesmasOn: method(() => DATA.beesmasOn),
    exportLogs: method(() => (loadState().recentLogs || []).map((log) => Object.values(log).join(" ")).join("\n")),

    getPlanterDropPlanters: method(() => deepClone(DATA.planterDropPlanters)),
    getPlanterDrops: method(() => deepClone(DATA.planterDrops)),
    getPlanterForecast: method(() => null),
    getPlanterDueTimes: method(() => []),
    getPlanterHeldSeconds: method(() => 0),
    readPlanterTimes: method(readTimes),
    getStickerNames: method(() => deepClone(DATA.stickerNames)),

    getQuestObjectiveTypes: method(() => deepClone(DATA.questObjectives)),
    getQuestGatherDefaults: method((objective) => deepClone(DATA.questDefaults[objective])),

    saveAlarmList: method((profileName, alarms) => {
      const state = loadState();
      if (profileName !== state.currentProfile) return false;
      getCurrentProfile(state).alarms = alarms;
      saveState(state);
      return true;
    }),
    getAlarmStatus: method(() => savedAlarms().map(alarmStatus)),
    startAlarm: method(startAlarmClock),
    pauseAlarm: method((id) => {
      const alarm = savedAlarms().find((entry) => entry.id === id);
      if (alarm) alarmStatus(alarm);
      if (alarmClocks[id]) alarmClocks[id].deadline = null;
      return { ok: true };
    }),
    resetAlarm: method((id) => {
      delete alarmClocks[id];
      return startAlarmClock(id);
    }),
    silenceAlarm: method((id) => {
      if (alarmClocks[id]) alarmClocks[id].alerting = false;
      return { ok: true };
    }),

    getServerHopState: method(() => SERVER_LIST),
    refreshServerList: method(() => SERVER_LIST),
    startServerHopTool: method(() => ({ ok: false, message: NOT_IN_DEMO })),
    startNightHopTool: method(() => ({ ok: false, message: NOT_IN_DEMO })),

    getSsaRollerStatus: method(() => ({ ...SSA_ROLLER_STATUS })),
    startSsaRollerTool: method(() => ({ ok: false, message: NOT_IN_DEMO })),
    stopSsaRollerTool: method(() => ({ ok: true, message: "Stopped" })),
    toggleHotbarBuffPause: method(() => ({ ok: false, message: NOT_IN_DEMO })),
    sendTadAltToField: method(() => ({ ok: false, message: NOT_IN_DEMO })),

    getDiagnostics: method(() => NO_DIAGNOSTICS),
    startDiagnostics: method(() => ({ ...NO_DIAGNOSTICS, report: NOT_IN_DEMO })),
    stopDiagnostics: method(() => NO_DIAGNOSTICS),
    clearDiagnostics: method(() => NO_DIAGNOSTICS),

    importNatroConfig: method(() => [false, NOT_IN_DEMO]),
    openDocs: method((page) => {
      window.open(`https://www.fuzzymacro.com/docs/${page}`, "_blank", "noopener,noreferrer");
      return true;
    }),
    openMiniWindow: method(() => window.alert("The mini window is not available in the website demo.")),
    setMiniWindowOnTop: method((value) => {
      const state = loadState();
      state.general.mini_window_on_top = !!value;
      saveState(state);
      return true;
    }),

    getSystemFonts: method(() => []),
    getVicHopStats: method(() => []),
    getTadAltStatus: method(() => ({})),
    getModelDownloadProgress: method(() => null),
    getModelDownloadStatus: method(() => ({ running: false, progress: null, result: null })),
    usesLegacyDiscordBot: method(() => false),
    moveBlenderSlots: method(() => true),
    setKeybindRecording: method(() => true),
    openLogFolder: method(() => false),
    openInteractiveReport: method(() => false),

    openLink: method((url) => {
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      return true;
    }),
  };
})();
