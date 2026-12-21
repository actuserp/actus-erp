// Website editor shell (V1): Puck wrapped in an Actus toolbar.
// Figma-like shell: Puck supplies the layers panel (outline, which
// only selects blocks in 0.20.2; the Actus Blocks panel below does
// the reordering), the properties panel (fields), device previews
// (desktop/tablet/mobile), zoom, and undo/redo in its header. This shell
// adds the Actus layer on top: back to Pages, Save, Publish, the AI
// generate/refine box, and the version list with one-click restore.
//
// Undo/redo covers hand edits AND AI edits AND version restores: an AI
// result or a restore is applied with dispatch({ type: "setData",
// recordHistory: true }), so Puck records it in the same history the
// header undo/redo buttons walk. Every AI change and every manual save
// also creates a row in website:page-versions, so a bad AI edit can be
// restored even after the session's history is gone.
//
// Mounted by crm-app.js (renderWebsiteEditor) through the mount function
// CrmApp.tsx exposes on window: the ERP app is vanilla JS and owns the
// #pageInner container, so React mounts a fresh root into it.

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Puck, usePuck, type Data, type PuckAction } from "@measured/puck";
import "@measured/puck/puck.css";
import { puckConfig, WEBSITE_VIEWPORTS, type WebsiteJob } from "./puck-config";
import { useConfirm } from "@/components/ConfirmModal";
import { WebsiteDataProvider, type WebsiteBlockData } from "./block-components";
import { diffPuckData } from "@/lib/website/builder";
import PostSeoPanel from "./PostSeoPanel";
import { createEmptyPage, extractPuckSeoText, makeBlock, parsePuckBody, stringifyPuckBody, syncTemplateBindingFields, validatePuckData, type PuckData, type PuckSeoText } from "@/lib/website/puck-data";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

export type WebsiteVersion = {
  id: string;
  label: string;
  created: string;
  source: string;
  body: string;
};

export type WebsiteEditorProps = {
  pageId: string;
  pageTitle: string;
  pageSlug: string;
  pageStatus: string;
  // The stored Body cell: a JSON string of Puck data. Parsed here so a
  // blank or corrupt body opens as an empty page instead of failing.
  initialBody: string;
  jobs: WebsiteJob[];
  versions: WebsiteVersion[];
  siteSlug?: string;
};

// website:pages columns: 0 Page, 1 Slug, 2 Status, 3 Body.
const TITLE_SEED_IDX = 0;
const BODY_SEED_IDX = 3;
const STATUS_SEED_IDX = 2;

function puckTitle(data: PuckData): string {
  const title = (data.root?.props as { title?: unknown } | undefined)?.title;
  return typeof title === "string" ? title.trim() : "";
}

async function savePageCell(pageId: string, seedIdx: number, value: string): Promise<void> {
  const res = await guardedFetch("/api/seed-rows/cell", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dbKey: "website:pages", rowId: pageId, seedIdx, value }),
  });
  if (!res.ok) throw new Error(`Save failed (${res.status}).`);
}

async function savePageBody(pageId: string, data: PuckData): Promise<void> {
  // A rename in the editor root title saves to the Page title cell
  // too, before the body, one save at a time. Saving only the body
  // left Pages and search showing the old name. Sequential saves
  // matter: each cell save rewrites the whole row on the server.
  const title = puckTitle(data);
  if (title !== "") await savePageCell(pageId, TITLE_SEED_IDX, title);
  // Block copy is authoritative (W2): refresh the binding snapshot
  // from the blocks being saved so it can never render stale copy.
  await savePageCell(pageId, BODY_SEED_IDX, stringifyPuckBody(syncTemplateBindingFields(data)));
}

async function savePageStatus(pageId: string, status: string): Promise<void> {
  const res = await guardedFetch("/api/seed-rows/cell", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dbKey: "website:pages", rowId: pageId, seedIdx: STATUS_SEED_IDX, value: status }),
  });
  if (!res.ok) throw new Error(`Status save failed (${res.status}).`);
}

async function createVersion(pageId: string, source: string, data: PuckData): Promise<WebsiteVersion> {
  const res = await guardedFetch("/api/website/versions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pageId, source, body: stringifyPuckBody(data) }),
  });
  if (!res.ok) throw new Error(`Version save failed (${res.status}).`);
  const json = (await res.json()) as { version: WebsiteVersion };
  return json.version;
}

// Captures Puck's dispatch from inside the Puck tree (renderHeaderActions
// runs inside the provider) so the shell can apply AI results and version
// restores as undoable history entries.
function DispatchCapture({ onDispatch }: { onDispatch: (d: (a: PuckAction) => void) => void }) {
  const { dispatch } = usePuck();
  useEffect(() => {
    onDispatch(dispatch);
  }, [dispatch, onDispatch]);
  return null;
}

export default function WebsiteEditor(props: WebsiteEditorProps) {
  const { confirm, confirmModal } = useConfirm();
  const [initialData] = useState<PuckData>(
    () => parsePuckBody(props.initialBody) || createEmptyPage(props.pageTitle)
  );
  const [versions, setVersions] = useState<WebsiteVersion[]>(() => [...new Map(props.versions.map((v) => [v.id, v])).values()]);
  const [status, setStatus] = useState(props.pageStatus);
  const [title, setTitle] = useState(props.pageTitle);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMode, setAiMode] = useState<"generate" | "refine">("refine");
  const [aiNote, setAiNote] = useState("");
  const [saveNote, setSaveNote] = useState("");
  const [blockTypes, setBlockTypes] = useState<string[]>(() => initialData.content.map((c) => c.type));
  const [blockData, setBlockData] = useState<WebsiteBlockData>({ jobs: props.jobs, records: {} });
  const [proposals, setProposals] = useState<{ id: string; kind: string; title: string; detail: string; status: string }[]>([]);
  // WordPress backend layout (Dec 15, 2026): panel toggles and
  // Post / Block settings tabs in the sticky top bar.
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  const [settingsTab, setSettingsTab] = useState<"post" | "block">("block");
  const [seoText, setSeoText] = useState<PuckSeoText>({ bodyText: "", headings: [], images: [] });
  const dataRef = useRef<PuckData>(initialData);
  const dispatchRef = useRef<((a: PuckAction) => void) | null>(null);

  useEffect(() => {
    let live = true;
    guardedFetch("/api/website/block-data", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: initialData }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (live && json?.blockData) setBlockData(json.blockData as WebsiteBlockData);
      })
      .catch(() => undefined);
    guardedFetch("/api/website/proposals")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (live && Array.isArray(json?.proposals)) setProposals(json.proposals);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onDispatch = useCallback((d: (a: PuckAction) => void) => {
    dispatchRef.current = d;
  }, []);

  const applyData = useCallback((next: PuckData) => {
    dataRef.current = next;
    setBlockTypes(next.content.map((c) => c.type));
    const dispatch = dispatchRef.current;
    if (dispatch) dispatch({ type: "setData", data: next as unknown as Data, recordHistory: true });
  }, []);

  // Puck 0.20.2's outline panel only selects blocks; it cannot
  // reorder them (Dec 13, 2026 evening sweep). This Actus block list
  // moves a block up or down through the same undoable setData path
  // AI edits and version restores use.
  const moveBlock = useCallback(
    (index: number, delta: number) => {
      const data = dataRef.current;
      const target = index + delta;
      if (target < 0 || target >= data.content.length) return;
      const content = data.content.slice();
      const [moved] = content.splice(index, 1);
      content.splice(target, 0, moved);
      applyData({ ...data, content });
    },
    [applyData]
  );

  const handleSave = useCallback(
    async (nextStatus?: string) => {
      setSaveNote("Saving…");
      try {
        const data = dataRef.current;
        await savePageBody(props.pageId, data);
        if (puckTitle(data)) setTitle(puckTitle(data));
        const version = await createVersion(props.pageId, nextStatus === "Published" ? "publish" : "manual", data);
        setVersions((v) => [version, ...v.filter((x) => x.id !== version.id)]);
        if (nextStatus) {
          await savePageStatus(props.pageId, nextStatus);
          setStatus(nextStatus);
        }
        setSaveNote(nextStatus === "Published" ? "Published. Version saved." : "Saved. Version saved.");
      } catch (err) {
        setSaveNote(err instanceof Error ? err.message : "Save failed.");
      }
    },
    [props.pageId]
  );

  const handleDelete = useCallback(async () => {
    if (!(await confirm({ title: `Delete website page "${title}"?`, body: "This removes the page and cannot be undone.", confirmLabel: "Delete page", danger: true }))) return;
    try {
      const res = await guardedFetch("/api/seed-rows/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dbKey: "website:pages", rowId: props.pageId }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; deleted?: boolean; error?: string };
      if (!res.ok || !(json.ok || json.deleted)) throw new Error(json.error || `Delete failed (${res.status}).`);
      (window as unknown as { __actusDeletedWebsitePageId?: string }).__actusDeletedWebsitePageId = props.pageId;
      window.location.hash = "#/website/website-editor";
    } catch (err) {
      setSaveNote(err instanceof Error ? err.message : "Delete failed.");
    }
  }, [props.pageId, title, confirm]);

  const handlePublish = useCallback(
    async (data: Data) => {
      const valid = validatePuckData(data);
      if (valid) dataRef.current = valid;
      // Save the draft and version first, then publish through the
      // guarded route so slug and body checks always run.
      await handleSave();
      const res = await guardedFetch("/api/website/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dbKey: "website:pages", id: props.pageId, action: "publish" }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; url?: string };
      if (!res.ok || !json.ok) {
        setSaveNote(json.error || `Publish failed (${res.status}). The draft is saved.`);
        return;
      }
      setStatus("Published");
      setSaveNote(`Published at ${json.url || "/site/" + props.pageSlug}. Version saved.`);
    },
    [handleSave, props.pageId, props.pageSlug]
  );

  const proposalAction = useCallback(
    async (action: string, extra: Record<string, unknown> = {}) => {
      setSaveNote("Working on proposals...");
      try {
        const res = await guardedFetch("/api/website/proposals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...extra }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          proposal?: { id: string; kind: string; title: string; detail: string; status: string };
          proposals?: { id: string; kind: string; title: string; detail: string; status: string }[];
          error?: string;
        };
        if (!res.ok) throw new Error(json.error || `Proposal request failed (${res.status}).`);
        const fresh = json.proposals ?? (json.proposal ? [json.proposal] : []);
        setProposals((prev) => {
          const ids = new Set(fresh.map((f) => f.id));
          return [...fresh, ...prev.filter((x) => !ids.has(x.id))];
        });
        setSaveNote(
          action === "decide"
            ? "Decision saved. Approved proposals create an unpublished draft."
            : `${fresh.length} proposal${fresh.length === 1 ? "" : "s"} ready for approval. Nothing was published.`
        );
      } catch (err) {
        setSaveNote(err instanceof Error ? err.message : "Proposal request failed.");
      }
    },
    []
  );

  const handleAi = useCallback(async () => {
    const prompt = aiPrompt.trim();
    if (!prompt || aiBusy) return;
    setAiBusy(true);
    setAiNote(aiMode === "generate" ? "Generating page…" : "Refining page…");
    try {
      const res = await guardedFetch("/api/website/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          aiMode === "generate"
            ? { action: "generate", prompt }
            : { action: "refine", data: dataRef.current, instruction: prompt }
        ),
      });
      const json = (await res.json()) as { data?: unknown; provider?: string; error?: string };
      if (!res.ok || !json.data) throw new Error(json.error || `AI request failed (${res.status}).`);
      const next = validatePuckData(json.data);
      if (!next) throw new Error("The AI returned page data the editor could not use.");
      applyData(next);
      const version = await createVersion(props.pageId, "ai", next);
      setVersions((v) => [version, ...v.filter((x) => x.id !== version.id)]);
      await savePageBody(props.pageId, next);
      if (puckTitle(next)) setTitle(puckTitle(next));
      setAiNote(
        `Done (${json.provider === "groq" ? "Groq" : "template fallback"}). Undo reverses it, or restore any version below.`
      );
      setAiPrompt("");
    } catch (err) {
      setAiNote(err instanceof Error ? err.message : "AI request failed.");
    } finally {
      setAiBusy(false);
    }
  }, [aiPrompt, aiBusy, aiMode, applyData, props.pageId]);

  const handleRestore = useCallback(
    async (version: WebsiteVersion) => {
      const data = parsePuckBody(version.body);
      if (!data) {
        setSaveNote("That version could not be read.");
        return;
      }
      applyData(data);
      setSaveNote(`Restored ${version.label}. Save to keep it.`);
      try {
        const saved = await createVersion(props.pageId, "restore", data);
        setVersions((v) => [saved, ...v.filter((x) => x.id !== saved.id)]);
        await savePageBody(props.pageId, data);
        if (puckTitle(data)) setTitle(puckTitle(data));
        setSaveNote(`Restored ${version.label} and saved.`);
      } catch (err) {
        setSaveNote(err instanceof Error ? err.message : "Restore saved the page but the version row failed.");
      }
    },
    [applyData, props.pageId]
  );

  return (
    <div className={`website-editor${showLeft ? "" : " hide-left"}${showRight ? "" : " hide-right"}`}>
      {confirmModal}
      <div className="website-editor-bar">
        <a className="website-editor-back" href="#/website/wb-pages">
          ← Pages
        </a>
        <span className="website-editor-title">{title}</span>
        <span className="website-editor-status">{status}</span>
        <span className="website-editor-slug">/{props.pageSlug}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn" aria-pressed={showLeft} onClick={() => setShowLeft((v) => !v)}>
          {showLeft ? "Hide components" : "Show components"}
        </button>
        <button type="button" className="btn" aria-pressed={showRight} onClick={() => setShowRight((v) => !v)}>
          {showRight ? "Hide settings" : "Show settings"}
        </button>
        <span className="website-editor-tabs" role="tablist" aria-label="Settings">
          <button type="button" role="tab" aria-selected={settingsTab === "post"} onClick={() => { setSettingsTab("post"); setSeoText(extractPuckSeoText(dataRef.current)); }}>
            Post
          </button>
          <button type="button" role="tab" aria-selected={settingsTab === "block"} onClick={() => setSettingsTab("block")}>
            Block
          </button>
        </span>
        <button type="button" className="btn" onClick={() => { const data = dataRef.current; applyData({ ...data, content: [...data.content, makeBlock("JobsList", { heading: "Open roles", subheading: "Join the team.", showClosed: false })] }); setSaveNote("Jobs list added. Save to keep it."); }}>
          Add Jobs list
        </button>
        <a className="btn" href={`/website-preview/${props.siteSlug || "main-site"}/${props.pageSlug}`} target="_blank" rel="noreferrer">
          Staging preview
        </a>
        <button type="button" className="btn" onClick={handleDelete} aria-label={`Delete page ${title}`}>
          Delete page
        </button>
        <button type="button" className="btn btn-primary" onClick={() => handleSave()}>
          Save
        </button>
      </div>

      <div className="website-editor-ai">
        <select
          aria-label="AI action"
          value={aiMode}
          onChange={(e) => setAiMode(e.target.value as "generate" | "refine")}
        >
          <option value="refine">Refine this page</option>
          <option value="generate">Generate a new page</option>
        </select>
        <input
          type="text"
          value={aiPrompt}
          onChange={(e) => setAiPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleAi();
          }}
          placeholder={
            aiMode === "generate"
              ? 'e.g. a 5-page site for a plumbing company in Charlotte'
              : 'e.g. make the hero darker and add a testimonials section'
          }
          aria-label="AI instruction"
        />
        <button type="button" className="btn btn-primary" disabled={aiBusy || !aiPrompt.trim()} onClick={handleAi}>
          {aiBusy ? "Working…" : aiMode === "generate" ? "Generate" : "Refine"}
        </button>
        <span className="website-editor-note">{aiNote || saveNote}</span>
      </div>

      <div className={`website-editor-main${settingsTab === "post" && showRight ? " post-tab" : ""}`}>
      <div className="website-editor-canvas">
        <WebsiteDataProvider data={blockData}>
          <Puck
            config={puckConfig}
            data={initialData as unknown as Data}
            onChange={(data) => {
              dataRef.current = data as unknown as PuckData;
              setBlockTypes(dataRef.current.content.map((c) => c.type));
              const nextTitle = puckTitle(dataRef.current);
              if (nextTitle && nextTitle !== title) setTitle(nextTitle);
            }}
            onPublish={handlePublish}
            headerTitle={title}
            headerPath={`/website/${props.pageSlug}`}
            viewports={WEBSITE_VIEWPORTS}
            renderHeaderActions={() => <DispatchCapture onDispatch={onDispatch} />}
          />
        </WebsiteDataProvider>
      </div>
        {settingsTab === "post" && showRight ? (
          <aside className="website-editor-post" aria-label="Post settings">
            <h3>Post</h3>
            <section>
              <strong>Status</strong>
              <span>{status}</span>
              <strong>Slug</strong>
              <span>/{props.pageSlug}</span>
              <strong>Blocks</strong>
              <span>{blockTypes.length}</span>
            </section>
            <details>
              <summary>SEO</summary>
              <PostSeoPanel targetId={props.pageId} bodyText={seoText.bodyText} headings={seoText.headings} images={seoText.images} />
            </details>
            <details>
              <summary>Versions ({versions.length})</summary>
              <span className="website-editor-note">Restore from the Versions meta box below the canvas.</span>
            </details>
          </aside>
        ) : null}
      </div>

      <div className="website-editor-meta">
        <details data-testid="website-editor-seo">
          <summary>SEO</summary>
          <PostSeoPanel targetId={props.pageId} bodyText={seoText.bodyText} headings={seoText.headings} images={seoText.images} />
        </details>

        <details className="website-editor-meta-box" data-testid="website-editor-blocks">
          <summary>Blocks in order ({blockTypes.length})</summary>
          {blockTypes.length === 0 ? (
            <p>No blocks yet. Add one from the editor panel.</p>
          ) : (
            <ul>
              {blockTypes.map((type, i) => (
                <li key={i}>
                  <strong>{type}</strong>
                  <button type="button" className="btn" disabled={i === 0} onClick={() => moveBlock(i, -1)} aria-label={`Move ${type} up`}>
                    Move up
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={i === blockTypes.length - 1}
                    onClick={() => moveBlock(i, 1)}
                    aria-label={`Move ${type} down`}
                  >
                    Move down
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="website-editor-note">Moving a block is undoable. Save to keep the new order.</p>
        </details>

        <details className="website-editor-meta-box">
          <summary>Versions ({versions.length})</summary>
          {versions.length === 0 ? (
            <p>No versions yet. Saving creates one.</p>
          ) : (
            <ul>
              {versions.map((v) => (
                <li key={v.id}>
                  <strong>{v.label}</strong> · {v.created} · {v.source}
                  <button type="button" className="btn" onClick={() => handleRestore(v)}>
                    Restore
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      await handleRestore(v);
                      const data = parsePuckBody(v.body);
                      if (data) await handlePublish(data as unknown as Data);
                    }}
                  >
                    Roll back and publish
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="website-editor-note">
            Every AI change and manual save creates a version. Restoring is one click and is itself undoable.
          </p>
        </details>

        <details className="website-editor-meta-box" data-testid="website-editor-diff">
          <summary>Visual diff against the last saved version</summary>
          {versions.length === 0 ? (
            <p>No saved version yet. Save once, then edits show here.</p>
          ) : (
            (() => {
              const diff = diffPuckData(parsePuckBody(versions[0].body), dataRef.current);
              return (
                <ul>
                  {diff.added.map((b) => (
                    <li key={b.id}>Added {b.type}</li>
                  ))}
                  {diff.removed.map((b) => (
                    <li key={b.id}>Removed {b.type}</li>
                  ))}
                  {diff.changed.map((b) => (
                    <li key={b.id}>
                      Changed {b.type}: {b.fields.join(", ")}
                    </li>
                  ))}
                  {diff.moved.map((b) => (
                    <li key={b.id}>
                      Moved {b.type} from position {b.from + 1} to {b.to + 1}
                    </li>
                  ))}
                  {diff.added.length + diff.removed.length + diff.changed.length + diff.moved.length === 0 ? (
                    <li>No changes since the last saved version.</li>
                  ) : null}
                </ul>
              );
            })()
          )}
        </details>

        <details className="website-editor-meta-box" data-testid="website-editor-proposals">
          <summary>Approval queue ({proposals.filter((x) => x.status === "pending").length} pending)</summary>
          <p className="website-editor-note">
            AI drafts, conversion ideas, and constraint website actions wait here. Approval creates an
            unpublished draft. Publishing stays your call in the editor.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            <button type="button" className="btn" onClick={() => proposalAction("ai-draft", { instruction: aiPrompt.trim() || "A landing page for our best offer" })}>
              AI draft for approval
            </button>
            <button type="button" className="btn" onClick={() => proposalAction("conversion", { pageId: props.pageId })}>
              Conversion checks
            </button>
            <button type="button" className="btn" onClick={() => proposalAction("constraint")}>
              Constraint website actions
            </button>
            <button type="button" className="btn" onClick={() => proposalAction("actus-starter")}>
              Actus starter draft
            </button>
          </div>
          {proposals.length === 0 ? (
            <p>No proposals yet.</p>
          ) : (
            <ul>
              {proposals.map((x) => (
                <li key={x.id}>
                  <strong>{x.title}</strong> · {x.status}
                  <div>{x.detail}</div>
                  {x.status === "pending" ? (
                    <>
                      <button type="button" className="btn" onClick={() => proposalAction("decide", { id: x.id, approve: true })}>
                        Approve draft
                      </button>
                      <button type="button" className="btn" onClick={() => proposalAction("decide", { id: x.id, approve: false })}>
                        Reject
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </details>

      </div>
    </div>
  );
}
