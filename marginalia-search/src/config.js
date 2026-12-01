// Branding. Change these to rename or re-skin the app.

// The name shown in the header and the browser tab.
export const DISPLAY_NAME = 'Article Search';

// Optional. A path or URL to a logo image (for example '/logo.svg', with the file
// placed in a `public/` folder). When set, the logo replaces the name and the
// default mark in the header. Leave empty to show DISPLAY_NAME.
export const DISPLAY_LOGO = '';

// Counterfactual searches. When true, every page of results also shows an amber
// block: an example counterfactual question, a search written from it, and that
// search's results. When false, none of that runs: no extra AI calls, no extra
// OpenAlex searches, and no amber block. Does not affect the "Use as main search"
// hand-off from an existing link.
export const DO_COUNTERFACTUAL_QUERIES = true;

// Result-card actions. Set to false to hide the Save and Cite buttons.
export const SHOW_SAVE_AND_CITE_BUTTONS = false;
