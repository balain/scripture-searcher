// Saved preferences from older versions of the app. Pure, so `node --test` can check it.
// Preferences are saved as a full set, so a saved value can be the old default rather than a
// choice. Each version step below says which saved values to drop so the new default applies.
const preferenceVersion = 2;

function migratePreferences(saved) {
  const migrated = { ...saved };
  const version = Number(saved.preferenceVersion) || 1;
  // Version 2 raised the default passage size from 12 px to 18 px. 12 px was the default, and few
  // readers chose it, so treat it as unset. Any other saved size was a choice and stays.
  if (version < 2 && String(saved.verseSize) === '12') delete migrated.verseSize;
  migrated.preferenceVersion = preferenceVersion;
  return migrated;
}

export { migratePreferences, preferenceVersion };
