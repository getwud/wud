import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";

function getWatcherIcon() {
  return "mdi-update";
}

async function getAllWatchers() {
  if (isDemoMode()) {
    return mockService.getAllWatchers();
  }
  return apiFetch("api/watchers");
}

export { getWatcherIcon, getAllWatchers };

