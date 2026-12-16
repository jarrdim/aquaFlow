import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { setSessionUser } from "../lib/api";
import { SweetAlertToast } from "../components/SweetAlertToast";
import { usePrivacyMode } from "../lib/privacyMode";
import { canAccessPath, defaultAuthorizedPath } from "../lib/access";
import { TurnstileWidget } from "../components/TurnstileWidget";

export default function Login() {
  const { enabled: privacyMode } = usePrivacyMode();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [turnstileConfig, setTurnstileConfig] = useState<{ enabled: boolean; siteKey: string } | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const sessionExpired = searchParams.get("reason") === "expired";

  useEffect(() => {
    api.getTurnstileConfig()
      .then(setTurnstileConfig)
      .catch(() => {
        setTurnstileConfig({ enabled: false, siteKey: "" });
        setError("Login security configuration could not be loaded. Refresh and try again.");
      });
  }, []);

  const handleTurnstileToken = useCallback((token: string) => {
    setTurnstileToken(token);
    if (token) setError(null);
  }, []);
  const handleTurnstileUnavailable = useCallback((message: string) => setError(message), []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (turnstileConfig?.enabled && !turnstileToken) {
      setError("Complete the security verification before signing in.");
      return;
    }
    setLoading(true);
    try {
      const { user } = await api.login(username, password, turnstileToken);
      const sessionUser = { ...user, userId: String(user.userId) };
      setSessionUser(sessionUser);
      const requestedPath = searchParams.get("next");
      const next = requestedPath?.startsWith("/") && !requestedPath.startsWith("//") && canAccessPath(requestedPath, sessionUser)
        ? requestedPath
        : defaultAuthorizedPath(sessionUser);
      navigate(next, { replace: true });
    } catch (err: any) {
      setError(err.message ?? "Login failed");
      if (turnstileConfig?.enabled) setTurnstileReset((value) => value + 1);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center">
      <form onSubmit={handleSubmit} className="bg-white shadow-sm rounded-xl p-8 w-full max-w-sm border border-slate-200">
        <div className="mb-6 border-b border-slate-100 pb-5 text-center">
          <div className={privacyMode ? "mx-auto max-w-[250px] overflow-hidden rounded-xl bg-white ring-1 ring-amber-200" : ""}>
            <img
              src={privacyMode ? "/zevra-demo-logo.png" : "/samdamte-water-logo-print.png"}
              alt={privacyMode ? "Zevra Holdings Ltd demo branding" : "Samdamte Water Utility Management"}
              className={`mx-auto h-auto w-full object-contain ${privacyMode ? "scale-[1.42]" : "max-w-[250px]"}`}
            />
          </div>
          <p className="mt-3 text-sm text-slate-500">{privacyMode ? "Demo access to the management system" : "Sign in to the utility management system"}</p>
        </div>

        <SweetAlertToast
          message={sessionExpired && !error ? "Your session expired. Sign in again to continue." : ""}
          type="warning"
        />

        <label className="block text-sm font-medium mb-1">Username / Email</label>
        <input
          type="text"
          className="w-full border border-slate-300 rounded-md px-3 py-2 mb-4 text-sm"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          placeholder="Enter your username or email"
          autoFocus
        />

        <label className="block text-sm font-medium mb-1">Password</label>
        <input
          type="password"
          className="w-full border border-slate-300 rounded-md px-3 py-2 mb-4 text-sm"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
        />

        {turnstileConfig?.enabled && turnstileConfig.siteKey && (
          <div className="mb-4">
            <TurnstileWidget
              siteKey={turnstileConfig.siteKey}
              resetSignal={turnstileReset}
              onToken={handleTurnstileToken}
              onUnavailable={handleTurnstileUnavailable}
            />
          </div>
        )}

        <SweetAlertToast message={error} type="error" />

        <button
          disabled={loading || !turnstileConfig || (turnstileConfig.enabled && !turnstileToken)}
          className="w-full bg-aqua-700 hover:bg-aqua-600 text-white rounded-md py-2 text-sm font-medium disabled:opacity-50"
        >
          {loading ? "Signing in..." : "Sign in"}
        </button>
        <div className="mt-6 flex flex-wrap justify-center gap-x-4 gap-y-2 border-t border-slate-100 pt-4 text-xs">
          <Link to="/privacy" className="font-semibold text-aqua-700 hover:underline">Privacy Policy</Link>
          <Link to="/account-deletion" className="font-semibold text-aqua-700 hover:underline">Account deletion</Link>
        </div>
      </form>
    </div>
  );
}
