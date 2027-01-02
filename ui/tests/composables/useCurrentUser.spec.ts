import { defineComponent } from "vue";
import { mount } from "@vue/test-utils";
import {
  currentUserRef,
  ensureCurrentUser,
  resetCurrentUserState,
  setCurrentUser,
  useCurrentUser,
} from "@/composables/useCurrentUser";
import { getUser } from "@/services/auth";
import type { UserItem } from "@/services/user";

vi.mock("@/services/auth", () => ({
  getUser: vi.fn(),
}));

const adminUser: UserItem = {
  id: "u1",
  username: "admin",
  role: "admin",
  provider: "local",
};

const rwUser: UserItem = {
  id: "u2",
  username: "operator",
  role: "rw",
  provider: "local",
};

const roUser: UserItem = {
  id: "u3",
  username: "viewer",
  role: "ro",
  provider: "oidc",
};

function mountComposable() {
  let result!: ReturnType<typeof useCurrentUser>;
  const Host = defineComponent({
    setup() {
      result = useCurrentUser();
      return result;
    },
    template: "<div />",
  });

  const wrapper = mount(Host);
  return { wrapper, ...result };
}

describe("useCurrentUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCurrentUserState();
  });

  it("exposes default state before user is loaded (canWrite=true, isAdmin=false)", () => {
    const { currentUser, isAdmin, canWrite } = mountComposable();
    expect(currentUser.value).toBeNull();
    expect(isAdmin.value).toBe(false);
    expect(canWrite.value).toBe(true);
  });

  it("evaluates isAdmin and canWrite accurately for admin, rw, ro, and anonymous roles", () => {
    const { isAdmin, canWrite } = mountComposable();

    setCurrentUser(adminUser);
    expect(isAdmin.value).toBe(true);
    expect(canWrite.value).toBe(true);

    setCurrentUser(rwUser);
    expect(isAdmin.value).toBe(false);
    expect(canWrite.value).toBe(true);

    setCurrentUser(roUser);
    expect(isAdmin.value).toBe(false);
    expect(canWrite.value).toBe(false);

    setCurrentUser({
      id: "anonymous",
      username: "anonymous",
      role: "admin",
      provider: "local",
    });
    expect(isAdmin.value).toBe(true);
    expect(canWrite.value).toBe(true);

    setCurrentUser(null);
    expect(currentUserRef.value).toBeNull();
    expect(isAdmin.value).toBe(false);
    expect(canWrite.value).toBe(true);
  });

  it("deduplicates concurrent ensureCurrentUser calls into a single getUser request", async () => {
    let resolveUser!: (user: UserItem) => void;
    (getUser as ReturnType<typeof vi.fn>).mockImplementation(
      () =>
        new Promise<UserItem>((resolve) => {
          resolveUser = resolve;
        }),
    );

    const p1 = ensureCurrentUser();
    const p2 = ensureCurrentUser();
    const p3 = ensureCurrentUser();

    expect(getUser).toHaveBeenCalledTimes(1);

    resolveUser(adminUser);
    const [u1, u2, u3] = await Promise.all([p1, p2, p3]);

    expect(u1).toEqual(adminUser);
    expect(u2).toEqual(adminUser);
    expect(u3).toEqual(adminUser);
    expect(currentUserRef.value).toEqual(adminUser);

    // Subsequent call returns cached user without fetching again
    const u4 = await ensureCurrentUser();
    expect(u4).toEqual(adminUser);
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it("returns cached user immediately when setCurrentUser was already called", async () => {
    setCurrentUser(rwUser);
    const user = await ensureCurrentUser();
    expect(user).toEqual(rwUser);
    expect(getUser).not.toHaveBeenCalled();
  });

  it("normalizes undefined response from getUser to null", async () => {
    (getUser as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const user = await ensureCurrentUser();
    expect(user).toBeNull();
    expect(currentUserRef.value).toBeNull();
  });

  it("recovers cleanly when getUser rejects and allows subsequent retries", async () => {
    (getUser as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("Network failure"))
      .mockResolvedValueOnce(roUser);

    const first = await ensureCurrentUser();
    expect(first).toBeNull();
    expect(currentUserRef.value).toBeNull();

    const second = await ensureCurrentUser();
    expect(second).toEqual(roUser);
    expect(currentUserRef.value).toEqual(roUser);
    expect(getUser).toHaveBeenCalledTimes(2);
  });

  it("ignores stale in-flight getUser result if setCurrentUser is called meanwhile", async () => {
    let resolveStale!: (user: UserItem) => void;
    (getUser as ReturnType<typeof vi.fn>).mockImplementation(
      () =>
        new Promise<UserItem>((resolve) => {
          resolveStale = resolve;
        }),
    );

    const inFlight = ensureCurrentUser();
    setCurrentUser(roUser);
    resolveStale(adminUser);

    const result = await inFlight;
    expect(result).toEqual(roUser);
    expect(currentUserRef.value).toEqual(roUser);
  });

  it("clears state on resetCurrentUserState", async () => {
    setCurrentUser(adminUser);
    resetCurrentUserState();
    expect(currentUserRef.value).toBeNull();

    (getUser as ReturnType<typeof vi.fn>).mockResolvedValue(rwUser);
    const user = await ensureCurrentUser();
    expect(user).toEqual(rwUser);
    expect(getUser).toHaveBeenCalledTimes(1);
  });
});
