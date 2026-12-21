"use client";

import { useMemo, useState } from "react";
import type { OnboardingDraft, OnboardingState } from "@/lib/company-onboarding";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

export type WizardInitial = {
  status: OnboardingState & { firstRun: boolean };
  verticals: { id: string; name: string; group: string; demoStatus: string; shipWeek: string; demoSlug: string | null; modulesOff: string[] }[];
  entities: { tag: string; legalName: string; status: string }[];
  roles: string[];
  modules: { id: string; label: string; desc: string }[];
  modulesOff: string[];
  team: { name: string; title: string; email: string; status: string }[];
  branding: { logo: string; colors: string };
  integrations: { stripe: boolean; groq: boolean };
  maps: { id: string; title: string; entity: string; demo: boolean }[];
  templates: { id: string; title: string; steps: string[] }[];
  user: string;
  workingEntity: string;
};

const STEP_TITLES = [
  "Your business",
  "Your vertical",
  "Demo data or clean start",
  "Your team",
  "Modules",
  "Branding",
  "Integrations",
  "First process",
  "Finish",
];

async function post(action: string, body: Record<string, unknown> = {}): Promise<{ ok?: boolean; error?: string; status?: OnboardingState; redirect?: string; [k: string]: unknown }> {
  const res = await guardedFetch("/api/onboarding", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, ...body }),
  });
  return (await res.json()) as { ok?: boolean; error?: string; status?: OnboardingState; redirect?: string; [k: string]: unknown };
}

export default function Wizard({ initial }: { initial: WizardInitial }) {
  const [status, setStatus] = useState<OnboardingState & { firstRun: boolean }>(initial.status);
  const [data, setData] = useState(initial);
  const [step, setStep] = useState(initial.status.step);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reviewing, setReviewing] = useState(false);

  const draft: OnboardingDraft = status.draft;
  const completed = status.completed && !reviewing;

  // Step 1 fields.
  const [businessName, setBusinessName] = useState(draft.businessName);
  const [verticalId, setVerticalId] = useState(draft.verticalId);
  const [location, setLocation] = useState(draft.location);
  const [logo, setLogo] = useState(draft.logo || data.branding.logo);
  // Step 1 vertical combobox (Part B): type to filter, suggestions grouped
  // by category, arrow keys + Enter to pick, Escape to close.
  const [verticalQuery, setVerticalQuery] = useState(
    initial.verticals.find((v) => v.id === draft.verticalId)?.name || ""
  );
  const [verticalOpen, setVerticalOpen] = useState(false);
  const [verticalActive, setVerticalActive] = useState(0);
  // Step 3.
  const [startChoice, setStartChoice] = useState<"" | "clean" | "demo">(draft.startChoice);
  // Remove the pre-loaded demo companies at the start step. On by
  // default: after setup only the customer's own data should stay. The
  // working entity is never touched by the removal.
  const [removeDemos, setRemoveDemos] = useState(draft.removeDemos);
  // Step 4.
  const [personName, setPersonName] = useState(draft.pendingTeamName);
  const [personEmail, setPersonEmail] = useState(draft.pendingTeamEmail);
  const [personRole, setPersonRole] = useState(draft.pendingTeamRole || data.roles[0] || "Staff");
  const [personTitle, setPersonTitle] = useState(draft.pendingTeamTitle);
  // Step 5.
  const [modulesOff, setModulesOff] = useState<string[]>(data.modulesOff);
  // Step 6.
  const [primaryColor, setPrimaryColor] = useState(draft.primaryColor);
  const [accentColor, setAccentColor] = useState(draft.accentColor);
  // Step 7.
  const [stripePublishable, setStripePublishable] = useState("");
  const [stripeSecret, setStripeSecret] = useState("");
  const [stripeWebhook, setStripeWebhook] = useState("");
  const [groqKey, setGroqKey] = useState("");
  // Step 8.
  const [mapPick, setMapPick] = useState(draft.mapPick);

  const vertical = useMemo(
    () => data.verticals.find((v) => v.id === verticalId) || null,
    [data.verticals, verticalId]
  );
  const demoMaps = useMemo(() => data.maps.filter((m) => m.demo), [data.maps]);
  const demoEntities = useMemo(() => data.entities.filter((e) => e.status === "Demo"), [data.entities]);
  // Demo entities the start step can remove: every Demo-status entity
  // except the working entity, which is the business being set up and is
  // never removed (it is renamed to the business in step 1).
  const removableDemos = useMemo(
    () => demoEntities.filter((e) => e.tag !== data.workingEntity),
    [demoEntities, data.workingEntity]
  );
  // The demo entity for the recap: the one this install's demo start
  // loaded, or the first Demo-status entity when the draft does not name
  // one (e.g. a pre-seeded demo on an already-completed install).
  const demoEntity = useMemo(() => {
    if (draft.demoEntityTag) return data.entities.find((e) => e.tag === draft.demoEntityTag) || null;
    return demoEntities[0] || null;
  }, [data.entities, demoEntities, draft.demoEntityTag]);
  // Grouped verticals must live here with the other hooks, above the early
  // return of the completed summary below. It used to sit after that return,
  // so clicking "Review setup" added a 29th hook and React threw "Rendered
  // more hooks than during the previous render" (Dec 8, 2026 walkthrough P0).
  const groupedVerticals = useMemo(() => {
    const groups = new Map<string, typeof data.verticals>();
    for (const v of data.verticals) {
      const list = groups.get(v.group) || [];
      list.push(v);
      groups.set(v.group, list);
    }
    return [...groups.entries()];
  }, [data.verticals]);

  // Vertical combobox suggestions: the typed query filters by vertical or
  // group name, group headings kept for the groups that still match.
  const filteredVerticalGroups = useMemo(() => {
    const q = verticalQuery.trim().toLowerCase();
    if (!q) return groupedVerticals;
    const out: typeof groupedVerticals = [];
    for (const [group, list] of groupedVerticals) {
      const hit = list.filter((v) => v.name.toLowerCase().includes(q) || group.toLowerCase().includes(q));
      if (hit.length) out.push([group, hit]);
    }
    return out;
  }, [groupedVerticals, verticalQuery]);
  const flatVerticals = useMemo(
    () => filteredVerticalGroups.flatMap(([, list]) => list),
    [filteredVerticalGroups]
  );

  function selectVertical(v: WizardInitial["verticals"][number]) {
    setVerticalId(v.id);
    setVerticalQuery(v.name);
    setVerticalOpen(false);
  }

  async function refresh() {
    const res = await guardedFetch("/api/onboarding");
    const json = (await res.json()) as WizardInitial & { status: OnboardingState & { firstRun: boolean } };
    setData({
      status: json.status,
      verticals: json.verticals,
      entities: json.entities,
      roles: json.roles,
      modules: json.modules,
      modulesOff: json.modulesOff,
      team: json.team,
      branding: json.branding,
      integrations: json.integrations,
      maps: json.maps,
      templates: json.templates,
      user: json.user,
      workingEntity: json.workingEntity,
    });
    setStatus(json.status);
    // The server is the source of truth for module toggles (the vertical
    // preset and the step 5 saves both land there); keep the step 5
    // checkboxes in sync after a refresh.
    setModulesOff(json.modulesOff || []);
  }

  function fail(message: string) {
    setError(message);
    setBusy(false);
  }

  // Every typed field, saved on Skip, Back, step chips, and Finish
  // later. Resuming setup shows each step as it was left. Keys from
  // the integrations step are never part of the draft.
  function typedDraft(): Partial<OnboardingDraft> {
    return {
      businessName,
      verticalId,
      location,
      logo,
      startChoice,
      removeDemos,
      modulesOff,
      primaryColor,
      accentColor,
      mapPick,
      pendingTeamName: personName,
      pendingTeamEmail: personEmail,
      pendingTeamRole: personRole,
      pendingTeamTitle: personTitle,
    };
  }

  async function goTo(next: number) {
    setError("");
    setNotice("");
    setBusy(true);
    const res = await post("save-draft", { step: next, draft: typedDraft() });
    if (res.error || !res.status) return fail(res.error || "Could not save progress.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    setStep(next);
    setBusy(false);
  }

  async function defer() {
    setBusy(true);
    const res = await post("defer", { step, draft: typedDraft() });
    if (res.error || !res.status) return fail(res.error || "Could not save progress.");
    // Straight to My Day: going to /erp first lands on a blank shell (no
    // modules, Back disabled) while the app redirects.
    window.location.href = "/erp#/reporting/my-day";
  }

  async function continueBusiness() {
    if (!businessName.trim()) return fail("Enter your business name, or Skip this step.");
    if (!verticalId) return fail("Pick your vertical from the list, or Skip this step.");
    setBusy(true);
    setError("");
    const res = await post("apply-business", { businessName, verticalId, location, logo });
    if (res.error || !res.status) return fail(res.error || "Could not save your business info.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    // Choosing the vertical applies its module preset (step 1, not just
    // step 2), so the step 5 toggles already reflect it.
    setModulesOff((res.modulesOff as string[]) || []);
    setStep(2);
    setBusy(false);
  }

  async function continueVertical() {
    if (!verticalId) return fail("Pick a vertical in step 1 first.");
    setBusy(true);
    setError("");
    const res = await post("apply-vertical", { verticalId });
    if (res.error || !res.status) return fail(res.error || "Could not apply the vertical.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    setModulesOff((res.modulesOff as string[]) || []);
    setStep(3);
    setBusy(false);
  }

  async function continueStart() {
    if (!startChoice) return fail("Pick clean start or demo data, or Skip this step.");
    if (startChoice === "demo" && !draft.demoSlug && !vertical?.demoSlug) {
      return fail("This vertical has no demo data yet. Pick a vertical with a demo, or start clean.");
    }
    setBusy(true);
    setError("");
    const res = await post("apply-start", { choice: startChoice, removeDemos });
    if (res.error || !res.status) return fail(res.error || "Could not apply the start choice.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    if (startChoice === "demo") {
      // Forward-compat hook for the entity switch: the app boots in
      // Entity 1 and crm-app.js does not read this key yet, so the recap
      // still offers the switch explicitly. See setDefaultEntity.
      const tag = (res.demo as { entityTag?: string } | null)?.entityTag;
      if (tag) {
        try { window.localStorage.setItem("actus-active-entity", tag); } catch { /* private mode */ }
      }
    }
    setNotice(
      startChoice === "demo"
        ? `Demo data loaded into ${(res.demo as { legalName?: string } | null)?.legalName || "a demo company"}. Your business starts clean.`
        : "My Business sample rows cleared from your business. Your books were left untouched."
    );
    await refresh();
    setStep(4);
    setBusy(false);
  }

  async function addPerson() {
    if (!personName.trim() || !personRole) return fail("A name and a role are required.");
    setBusy(true);
    setError("");
    const res = await post("add-team", { name: personName, email: personEmail, role: personRole, title: personTitle });
    if (res.error || !res.status) return fail(res.error || "Could not add that person.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    setPersonName("");
    setPersonEmail("");
    setPersonTitle("");
    await refresh();
    setBusy(false);
  }

  async function continueModules() {
    setBusy(true);
    setError("");
    const res = await post("set-modules", { modulesOff });
    if (res.error || !res.status) return fail(res.error || "Could not save the module choices.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    setStep(6);
    setBusy(false);
  }

  async function continueBranding() {
    setBusy(true);
    setError("");
    const res = await post("apply-branding", { logo, primaryColor, accentColor });
    if (res.error || !res.status) return fail(res.error || "Could not save branding.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    setStep(7);
    setBusy(false);
  }

  async function continueIntegrations(saveFirst: boolean) {
    setBusy(true);
    setError("");
    if (saveFirst && (stripePublishable || stripeSecret || stripeWebhook || groqKey)) {
      const res = await post("save-integrations", { stripePublishable, stripeSecret, stripeWebhook, groqKey });
      if (res.error || !res.status) return fail(res.error || "Could not save the keys.");
      setStatus({ ...res.status, firstRun: status.firstRun });
      setStripePublishable("");
      setStripeSecret("");
      setStripeWebhook("");
      setGroqKey("");
      setNotice("Keys saved on this computer. They are never shown back.");
      await refresh();
    } else {
      const res = await post("save-draft", { step: 8, draft: typedDraft() });
      if (res.error || !res.status) return fail(res.error || "Could not save progress.");
      setStatus({ ...res.status, firstRun: status.firstRun });
    }
    setStep(8);
    setBusy(false);
  }

  async function continueMap() {
    if (!mapPick) return fail("Pick a starter workflow, or Skip this step.");
    setBusy(true);
    setError("");
    const [kind, id] = mapPick.split(":", 2);
    const res = await post("create-map", kind === "demo" ? { copyMapId: id } : { templateId: id });
    if (res.error || !res.status) return fail(res.error || "Could not create the workflow.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    setStep(9);
    setBusy(false);
  }

  async function finish() {
    setBusy(true);
    setError("");
    const res = await post("finish", {});
    if (res.error || !res.status) return fail(res.error || "Could not finish setup.");
    setStatus({ ...res.status, firstRun: status.firstRun });
    window.location.href = (res.redirect as string) || "/erp";
  }

  // Bug 1: take the user to the demo entity. The server makes it the
  // default entity (and adds it to the Allowed list); the wizard also
  // writes the "actus-active-entity" localStorage key for a future
  // crm-app.js read. The app itself still boots in the business entity,
  // so the recap text tells the user to use the Entity switcher at the
  // top of the sidebar if it opens there.
  async function switchToDemoEntity(tag: string) {
    setBusy(true);
    setError("");
    const res = await post("set-default-entity", { entityTag: tag });
    if (res.error) return fail(res.error || "Could not switch entities.");
    try { window.localStorage.setItem("actus-active-entity", tag); } catch { /* private mode */ }
    setBusy(false);
    window.location.href = "/erp#/reporting/my-day";
  }

  function toggleModule(id: string) {
    setModulesOff((prev) => (prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]));
  }

  // ---- Completed summary -------------------------------------------------
  if (completed) {
    const entity = data.entities.find((e) => e.tag === data.workingEntity);
    return (
      <main className="ob-wrap">
        <div className="ob-card">
          <p className="ob-eyebrow">Actus is set up</p>
          <h1>{draft.businessName ? `${draft.businessName} is ready` : "Your business is ready"}</h1>
          <p>
            Setup is complete{status.completedAt ? ` (finished ${status.completedAt})` : ""}. Your business is{" "}
            <strong>{entity ? entity.legalName : draft.businessName || "ready"}</strong>
            {draft.mapTitle ? (
              <>
                {" "}and your first workflow branch is <strong>{draft.mapTitle}</strong>.
              </>
            ) : null}
          </p>
          <div className="ob-recap" aria-label="Setup recap">
            <div><span>Vertical</span><strong>{vertical ? vertical.name : "Not chosen"}</strong></div>
            <div><span>Workspace modules</span><strong>{data.modules.length - modulesOff.length} of {data.modules.length} on</strong></div>
            <div><span>Stripe</span><strong>{data.integrations.stripe ? "Connected" : "Not connected"}</strong></div>
            <div><span>Groq</span><strong>{data.integrations.groq ? "Connected" : "Not connected"}</strong></div>
            <div><span>Team</span><strong>{data.team.length === 0 ? "No team members yet" : `${data.team.length} member${data.team.length === 1 ? "" : "s"}`}</strong></div>
          </div>
          {demoEntity ? (
            <p className="ob-note">
              Demo data lives in <strong>{demoEntity.legalName}</strong>, separate from your business. Use the
              button below to open it. If the app opens on your business, use the business switcher at the top of
              the sidebar and pick {demoEntity.legalName}.
            </p>
          ) : null}
          <p className="ob-note">
            Setup runs once. If you need to change the business name, modules, branding, or integrations later, use Settings in the
            app; the clean / demo start cannot be run again, so your data is never wiped by re-opening setup.
          </p>
          <div className="ob-actions">
            <button type="button" className="ob-primary" onClick={() => { window.location.href = draft.mapId ? `/erp#/workflows/process-maps/${draft.mapId}` : "/erp"; }}>
              Open your process tree
            </button>
            {demoEntity ? (
              <button type="button" className="ob-btn" disabled={busy} onClick={() => switchToDemoEntity(demoEntity.tag)}>
                Open {demoEntity.legalName}
              </button>
            ) : null}
            <button type="button" className="ob-btn" onClick={() => setReviewing(true)}>
              Review setup
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="ob-wrap">
      <div className="ob-card">
        <p className="ob-eyebrow">First-run setup · Actus</p>
        <h1>Set up Actus for your business</h1>
        <p className="ob-sub">
          Nine quick steps. Every step can be skipped, your progress is saved, and you can finish later from Resume company
          setup in the account menu, from search, or from Settings. Running setup again never wipes your data: the clean / demo start runs once, at first-run time.
        </p>
        {status.grandfathered ? <p className="ob-note">This install already had data, so setup was marked done automatically.</p> : null}
        <ol className="ob-steps">
          {STEP_TITLES.map((title, i) => (
            <li key={title} className={i + 1 === step ? "active" : i + 1 < step ? "done" : ""}>
              <button
                type="button"
                className="ob-step-chip"
                disabled={busy}
                aria-current={i + 1 === step ? "step" : undefined}
                onClick={() => goTo(i + 1)}
              >
                {i + 1}. {title}
              </button>
            </li>
          ))}
        </ol>
        {error ? <p className="ob-error" role="alert">{error}</p> : null}
        {notice ? <p className="ob-notice" role="status">{notice}</p> : null}

        {step === 1 ? (
          <section>
            <h2>1 · Your business</h2>
            <label className="ob-field">Business name
              <input value={businessName} onChange={(e) => setBusinessName(e.target.value)} placeholder="e.g. Harbor & Thyme Bistro" />
            </label>
            <div className="ob-field"><span>Industry / vertical</span>
              <div className="ob-combo">
                <input
                  value={verticalQuery}
                  onChange={(e) => { setVerticalQuery(e.target.value); if (!e.target.value) setVerticalId(""); setVerticalOpen(true); setVerticalActive(0); }}
                  onFocus={() => setVerticalOpen(true)}
                  onBlur={() => setVerticalOpen(false)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") { e.preventDefault(); setVerticalOpen(true); setVerticalActive((a) => Math.min(a + 1, Math.max(flatVerticals.length - 1, 0))); }
                    else if (e.key === "ArrowUp") { e.preventDefault(); setVerticalActive((a) => Math.max(a - 1, 0)); }
                    else if (e.key === "Enter") { const pick = flatVerticals[verticalActive]; if (verticalOpen && pick) { e.preventDefault(); selectVertical(pick); } }
                    else if (e.key === "Escape") { setVerticalOpen(false); }
                  }}
                  placeholder="Type to search the 100 verticals..."
                  role="combobox"
                  aria-expanded={verticalOpen}
                  aria-controls="ob-vertical-list"
                  aria-autocomplete="list"
                  autoComplete="off"
                />
                {verticalOpen && flatVerticals.length > 0 ? (
                  <ul className="ob-combo-list" id="ob-vertical-list" role="listbox" aria-label="Verticals">
                    {filteredVerticalGroups.map(([group, list]) => (
                      <li key={group} role="presentation">
                        <div className="ob-combo-group">{group}</div>
                        {list.map((v) => {
                          const idx = flatVerticals.indexOf(v);
                          return (
                            <button
                              key={v.id}
                              type="button"
                              role="option"
                              aria-selected={v.id === verticalId}
                              className={idx === verticalActive ? "ob-combo-opt active" : "ob-combo-opt"}
                              onMouseDown={(e) => { e.preventDefault(); selectVertical(v); }}
                            >
                              {v.name}{v.demoSlug ? " · demo ready" : ""}
                            </button>
                          );
                        })}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {verticalOpen && flatVerticals.length === 0 ? (
                  <div className="ob-combo-list"><div className="ob-combo-empty">No vertical matches that search.</div></div>
                ) : null}
              </div>
            </div>
            <label className="ob-field">Location
              <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Fort Mill, SC" />
            </label>
            <label className="ob-field">Logo (text or image URL)
              <input value={logo} onChange={(e) => setLogo(e.target.value)} placeholder="e.g. HT or https://…/logo.png" />
            </label>
            <p className="ob-note">
              Your business keeps its books and takes the name you enter here. Nothing else is renamed.
            </p>
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy} onClick={continueBusiness}>Continue</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(2)}>Skip</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 2 ? (
          <section>
            <h2>2 · Your vertical</h2>
            {vertical ? (
              <>
                <p>
                  <strong>{vertical.name}</strong> · {vertical.group}
                </p>
                <p>
                  Demo data:{" "}
                  {vertical.demoSlug ? (
                    <>ready now (the {vertical.demoSlug} demo)</>
                  ) : (
                    <>not built yet{vertical.shipWeek ? ` · ships ${vertical.shipWeek}` : " · list only for now"}</>
                  )}
                </p>
                <p>
                  Module preset:{" "}
                  {vertical.modulesOff.length ? (
                    <>switches off {vertical.modulesOff.map((m) => data.modules.find((mod) => mod.id === m)?.label || m).join(", ")} for your business</>
                  ) : (
                    <>no modules switched off for this vertical</>
                  )}
                  . Templates, fields, and workflows come with the demo data in the next step, when a demo exists.
                </p>
                <p className="ob-note">
                  The preset is per user and per business: it hides those modules in your sidebar for your business only. The
                  global Modules switches and role permissions are untouched.
                </p>
              </>
            ) : (
              <p>Pick a vertical in step 1 first, or skip this step.</p>
            )}
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy || !vertical} onClick={continueVertical}>Apply this vertical</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(3)}>Skip</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(1)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 3 ? (
          <section>
            <h2>3 · Demo data or clean start</h2>
            {status.completed || draft.startApplied ? (
              <p className="ob-note">
                The start choice was already applied{ draft.startChoice ? ` (${draft.startChoice === "demo" ? "demo data" : "clean start"})` : ""}. It runs
                once, at first-run time, and cannot be run again, so your data is never wiped by re-opening setup.
              </p>
            ) : (
              <>
                <div className="ob-cards">
                  <button type="button" className={startChoice === "clean" ? "ob-pick selected" : "ob-pick"} onClick={() => setStartChoice("clean")}>
                    <strong>Start clean</strong>
                    <span>Your business starts empty. The My Business sample rows are cleared from it; your books stay as seeded.</span>
                  </button>
                  <button type="button" className={startChoice === "demo" ? "ob-pick selected" : "ob-pick"} disabled={!vertical?.demoSlug && !draft.demoSlug} onClick={() => setStartChoice("demo")}>
                    <strong>Start with demo data</strong>
                    <span>
                      {vertical?.demoSlug || draft.demoSlug
                        ? `Loads the ${vertical?.demoSlug || draft.demoSlug} demo into a demo company, so you can explore with example data while your business starts clean.`
                        : "No demo data exists for this vertical yet. Pick a vertical with a demo, or start clean."}
                    </span>
                  </button>
                </div>
                <p className="ob-note">
                  Clean start clears the Demo Company sample rows from your business (customers, deals, jobs, tasks, and the other
                  operational tables) plus the bank-feed inbox. It never touches the chart of accounts, journal entries, or bank
                  accounts, so the books stay balanced.
                </p>
                {removableDemos.length > 0 ? (
                  <label className="ob-check">
                    <input
                      type="checkbox"
                      checked={removeDemos}
                      onChange={(e) => setRemoveDemos(e.target.checked)}
                    />
                    <span>
                      Remove the pre-loaded demo companies (
                      {removableDemos.map((e) => e.legalName).join("; ")}). This deletes them and all
                      their records, so only your business stays. Your business is never touched.
                    </span>
                  </label>
                ) : null}
              </>
            )}
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy || status.completed || draft.startApplied} onClick={continueStart}>Apply and continue</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(4)}>Skip</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(2)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 4 ? (
          <section>
            <h2>4 · Your team</h2>
            <p>People in your business{data.team.length ? ":" : ": none yet."}</p>
            {data.team.length ? (
              <ul className="ob-list">
                {data.team.map((p) => (
                  <li key={p.name + p.email}>{p.name} · {p.title}{p.email ? ` · ${p.email}` : ""}</li>
                ))}
              </ul>
            ) : null}
            <div className="ob-grid">
              <label className="ob-field">Name
                <input value={personName} onChange={(e) => setPersonName(e.target.value)} placeholder="e.g. Sam Rivera" />
              </label>
              <label className="ob-field">Email
                <input value={personEmail} onChange={(e) => setPersonEmail(e.target.value)} placeholder="e.g. sam@example.com" />
              </label>
              <label className="ob-field">Role
                <select value={personRole} onChange={(e) => setPersonRole(e.target.value)}>
                  {data.roles.map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </label>
              <label className="ob-field">Job title (optional)
                <input value={personTitle} onChange={(e) => setPersonTitle(e.target.value)} placeholder="Defaults to the role" />
              </label>
            </div>
            <p className="ob-note">
              Roles are the existing ones: {data.roles.join(", ")}. A person added here gets a sign-in user with that role and access
              to your business.
            </p>
            <div className="ob-actions">
              <button type="button" className="ob-btn" disabled={busy} onClick={addPerson}>Add person</button>
              <button type="button" className="ob-primary" disabled={busy} onClick={() => goTo(5)}>Continue</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(5)}>Skip</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(3)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 5 ? (
          <section>
            <h2>5 · Modules</h2>
            <p>Your workspace starts with the standard tabs: CRM, Processes, Projects, Tasks, Meetings, and Library, plus My Day and Settings. Switch off modules you do not need here, and add tabs back any time from Add or hide tabs. Hidden tabs keep their data.</p>
            <ul className="ob-modules">
              {data.modules.map((m) => (
                <li key={m.id}>
                  <label className="ob-check">
                    <input type="checkbox" checked={!modulesOff.includes(m.id)} onChange={() => toggleModule(m.id)} />
                    <span><strong>{m.label}</strong>: {m.desc.replace(/\s*[\u2014\u2013]\s*/g, ", ")}</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy} onClick={continueModules}>Continue</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(6)}>Skip</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(4)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 6 ? (
          <section>
            <h2>6 · Branding</h2>
            <label className="ob-field">Logo (text or image URL)
              <input value={logo} onChange={(e) => setLogo(e.target.value)} placeholder="e.g. HT or https://…/logo.png" />
            </label>
            <div className="ob-grid">
              <label className="ob-field">Primary color
                <input type="color" value={primaryColor} onChange={(e) => setPrimaryColor(e.target.value)} />
                <span className="ob-hex">{primaryColor}</span>
              </label>
              <label className="ob-field">Accent color
                <input type="color" value={accentColor} onChange={(e) => setAccentColor(e.target.value)} />
                <span className="ob-hex">{accentColor}</span>
              </label>
            </div>
            <p className="ob-note">
              Saved to White labeling (Website &gt; White labeling), so your logo and colors show on the client portal, invoices, and
              emails.
            </p>
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy} onClick={continueBranding}>Continue</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(7)}>Skip</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(5)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 7 ? (
          <section>
            <h2>7 · Integrations</h2>
            <p>Optional. Skip this step and nothing breaks; add keys later in Settings.</p>
            <label className="ob-field">Stripe publishable key {data.integrations.stripe ? "(saved)" : ""}
              <input type="password" value={stripePublishable} onChange={(e) => setStripePublishable(e.target.value)} placeholder="pk_test_…" autoComplete="off" />
            </label>
            <label className="ob-field">Stripe secret key {data.integrations.stripe ? "(saved)" : ""}
              <input type="password" value={stripeSecret} onChange={(e) => setStripeSecret(e.target.value)} placeholder="sk_test_…" autoComplete="off" />
            </label>
            <label className="ob-field">Stripe webhook secret (optional)
              <input type="password" value={stripeWebhook} onChange={(e) => setStripeWebhook(e.target.value)} placeholder="whsec_…" autoComplete="off" />
            </label>
            <label className="ob-field">Groq API key (meeting transcription) {data.integrations.groq ? "(saved)" : ""}
              <input type="password" value={groqKey} onChange={(e) => setGroqKey(e.target.value)} placeholder="gsk_…" autoComplete="off" />
            </label>
            <p className="ob-note">Keys stay on this computer, in the settings tables, and are never shown back or sent anywhere by setup.</p>
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy} onClick={() => continueIntegrations(true)}>Save keys and continue</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => continueIntegrations(false)}>Skip</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(6)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 8 ? (
          <section>
            <h2>8 · First process</h2>
            <p>Pick a starter workflow for the first branch of your process tree, or copy one of the demo workflows into your business. Or skip this step. Finishing creates a first workflow for you.</p>
            <div className="ob-cards">
              {data.templates.map((t) => (
                <button key={t.id} type="button" className={mapPick === `template:${t.id}` ? "ob-pick selected" : "ob-pick"} onClick={() => setMapPick(`template:${t.id}`)}>
                  <strong>{t.title}</strong>
                  <span>{t.steps.join(" → ")}</span>
                </button>
              ))}
              {demoMaps.map((m) => (
                <button key={m.id} type="button" className={mapPick === `demo:${m.id}` ? "ob-pick selected" : "ob-pick"} onClick={() => setMapPick(`demo:${m.id}`)}>
                  <strong>Copy: {m.title}</strong>
                  <span>From the demo company, copied into {draft.businessName || "your business"}.</span>
                </button>
              ))}
            </div>
            {draft.mapId ? <p className="ob-note">Already created: {draft.mapTitle}. Picking another replaces it as your first process.</p> : null}
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy} onClick={continueMap}>Create workflow and continue</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(9)}>Skip</button>
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(7)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}

        {step === 9 ? (
          <section>
            <h2>9 · Finish</h2>
            <ul className="ob-list">
              <li>Business: <strong>{draft.businessName || businessName || "Not set"}</strong>{vertical ? ` · ${vertical.name}` : ""}</li>
              <li>Start: <strong>{draft.startApplied ? (draft.startChoice === "demo" ? `Demo data${demoEntity ? ` in ${demoEntity.legalName}` : ""}` : "Clean start") : "Skipped, sample data left as seeded"}</strong></li>
              <li>Team: <strong>{`${data.team.length} ${data.team.length === 1 ? "person" : "people"} in your business`}</strong></li>
              <li>Modules off: <strong>{modulesOff.length ? modulesOff.length : "none"}</strong></li>
              <li>Stripe: <strong>{data.integrations.stripe ? "Connected" : "Not connected"}</strong></li>
              <li>Groq: <strong>{data.integrations.groq ? "Connected" : "Not connected"}</strong></li>
              <li>First workflow: <strong>{draft.mapTitle || "A first workflow will be created"}</strong></li>
            </ul>
            {demoEntity ? (
              <p className="ob-note">
                Demo data lives in <strong>{demoEntity.legalName}</strong>, separate from your business. Use the
                button below to open it. If the app opens on your business, use the business switcher at the top of
                the sidebar and pick {demoEntity.legalName}. When you finish, the demo data is removed, so only your
                business data stays. Take a last look before finishing if you want to keep exploring it.
              </p>
            ) : null}
            <p className="ob-note">Finishing marks setup done and opens your one process tree. You can review setup later from Settings, then Company setup.</p>
            <div className="ob-actions">
              <button type="button" className="ob-primary" disabled={busy} onClick={finish}>Finish and open my process tree</button>
              {demoEntity ? (
                <button type="button" className="ob-btn" disabled={busy} onClick={() => switchToDemoEntity(demoEntity.tag)}>
                  Open {demoEntity.legalName} first
                </button>
              ) : null}
              <button type="button" className="ob-btn" disabled={busy} onClick={() => goTo(8)}>Back</button>
              <button type="button" className="ob-link" disabled={busy} onClick={defer}>Finish later</button>
            </div>
          </section>
        ) : null}
      </div>
    </main>
  );
}
