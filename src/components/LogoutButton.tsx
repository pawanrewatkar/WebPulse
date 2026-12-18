"use client";

/** Signs out of the team login and returns to the sign-in page. */
export default function LogoutButton() {
  return (
    <button
      type="button"
      className="ml-auto rounded-full bg-white/15 px-4 py-1.5 text-sm font-medium text-white ring-1 ring-white/30 transition hover:bg-white/25"
      onClick={async () => {
        await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
        window.location.href = "/login";
      }}
    >
      Logout
    </button>
  );
}
