import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";

function getAuthenticationIcon() {
  return "mdi-lock";
}

async function getAllAuthentications() {
  if (isDemoMode()) {
    return mockService.getAllAuthentications();
  }
  return apiFetch("api/authentications");
}

export { getAuthenticationIcon, getAllAuthentications };

