const API_BASE = "/api";

export function getToken() {
  return localStorage.getItem("nomandi_token");
}

export function setSession(token, user) {
  localStorage.setItem("nomandi_token", token);
  localStorage.setItem("nomandi_user", JSON.stringify(user));
}

export function getSessionUser() {
  try {
    return JSON.parse(localStorage.getItem("nomandi_user") || "null");
  } catch {
    return null;
  }
}

export function clearSession() {
  localStorage.removeItem("nomandi_token");
  localStorage.removeItem("nomandi_user");
}

export async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    body: options.body && typeof options.body !== "string" ? JSON.stringify(options.body) : options.body
  });
  if (response.status === 401) {
    clearSession();
    window.dispatchEvent(new Event("nomandi:logout"));
  }
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    throw new Error(payload?.error || "请求失败");
  }
  return payload;
}

export async function login(username, password) {
  const payload = await api("/auth/login", {
    method: "POST",
    body: { username, password }
  });
  setSession(payload.token, payload.user);
  return payload;
}
