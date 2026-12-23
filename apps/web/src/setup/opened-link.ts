const openedKey = "pipoca.opened-link";

// Single sign-on leaves the page and comes back to the front page, so the tab
// keeps the link that was opened until then.
export function keepOpenedLink(): void {
  try {
    sessionStorage.setItem(openedKey, location.hash);
  } catch {
    // Nothing kept.
  }
}

export function restoreOpenedLink(): void {
  try {
    const opened = sessionStorage.getItem(openedKey) ?? "";
    sessionStorage.removeItem(openedKey);

    if (location.hash === "" && opened !== "") {
      history.replaceState(null, "", opened);
    }
  } catch {
    // Nothing kept.
  }
}
