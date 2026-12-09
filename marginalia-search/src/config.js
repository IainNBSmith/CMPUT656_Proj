// Branding. Change these to rename or re-skin the app.

// The name shown in the header and the browser tab.
export const DISPLAY_NAME = 'Article Search';

// Optional. A path or URL to a logo image (for example '/logo.svg', with the file
// placed in a `public/` folder). When set, the logo replaces the name and the
// default mark in the header. Leave empty to show DISPLAY_NAME.
export const DISPLAY_LOGO = '';

// Counterfactual searches. When true, every page of results also shows an amber
// block: an example counterfactual question, a search written from it, and that
// search's results. When false, there is no amber block; whether the searches still
// run is set by ALWAYS_RUN_COUNTERFACTUAL_QUERIES below. Does not affect the "Use as
// main search" hand-off from an existing link. Ignored when STUDY_MODE is true.
export const DO_COUNTERFACTUAL_QUERIES = true;

// Study sessions. When true, DO_COUNTERFACTUAL_QUERIES is ignored: each participant's
// condition comes from the participant list (participants.csv, or PARTICIPANTS_CSV in
// .env), looked up by the ?pid= in their link. A link with no ID, or an ID not in the
// list, shows a message instead of the search page.
// ALWAYS_RUN_COUNTERFACTUAL_QUERIES still applies to participants without counterfactuals.
export const STUDY_MODE = true;

// Only matters when DO_COUNTERFACTUAL_QUERIES is false. When true, the counterfactual
// question, query and search still run on every page but are never shown, so a search
// takes as long as it does with counterfactuals on. When false, none of it runs: no
// extra AI calls and no extra OpenAlex searches.
// NOTE: this condition is set to control for variable query time, since I believed that 
//        setting a constant time would not be appropriate.
export const ALWAYS_RUN_COUNTERFACTUAL_QUERIES = true;

// Result-card extras. Set to false to hide the Save and Cite buttons and the green
// "Open access" label. The "Open access only" filter is always available.
export const REVEAL_COMPLEX_FEATURES = false;
