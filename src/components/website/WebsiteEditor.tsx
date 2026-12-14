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
import { puckConfig, WebsiteJobsProvider, WEBSITE_VIEWPORTS, type WebsiteJob } from "./puck-config";
import PostSeoPanel from "./PostSeoPanel";
import { createEmptyPage, extractPuckSeoText, parsePuckBody, stringifyPuckBody, validatePuckData, type PuckData, type PuckSeoText } from "@/lib/website/puck-data";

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
  const res = await fetch("/api/seed-rows/cell", {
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
  await savePageCell(pageId, BODY_SEED_IDX, stringifyPuckBody(data));
}

async function savePageStatus(pageId: string, status: string): Promise<void> {
  const res = await fetch("/api/seed-rows/cell", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dbKey: "website:pages", rowId: pageId, seedIdx: STATUS_SEED_IDX, value: status }),
  });
  if (!res.ok) throw new Error(`Status save failed (${res.status}).`);
}

async function createVersion(pageId: string, source: string, data: PuckData): Promise<WebsiteVersion> {
  const res = await fetch("/api/website/versions", {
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
  const [initialData] = useState<PuckData>(
    () => parsePuckBody(props.initialBody) || createEmptyPage(props.pageTitle)
  );
  const [versions, setVersions] = useState<WebsiteVersion[]>(props.versions);
  const [status, setStatus] = useState(props.pageStatus);
  const [title, setTitle] = useState(props.pageTitle);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMode, setAiMode] = useState<"generate" | "refine">("refine");
  const [aiNote, setAiNote] = useState("");
  const [saveNote, setSaveNote] = useState("");
  const [showVersions, setShowVersions] = useState(false);
  const [showBlocks, setShowBlocks] = useState(false);
  const [blockTypes, setBlockTypes] = useState<string[]>(() => initialData.content.map((c) => c.type));
  const [showSeo, setShowSeo] = useState(false);
  const [seoText, setSeoText] = useState<PuckSeoText>({ bodyText: "", headings: [], images: [] });
  const dataRef = useRef<PuckData>(initialData);
  const dispatchRef = useRef<((a: PuckAction) => void) | null>(null);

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
        setVersions((v) => [version, ...v]);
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

  const handlePublish = useCallback(
    async (data: Data) => {
      const valid = validatePuckData(data);
      if (valid) dataRef.current = valid;
      await handleSave("Published");
    },
    [handleSave]
  );

  const handleAi = useCallback(async () => {
    const prompt = aiPrompt.trim();
    if (!prompt || aiBusy) return;
    setAiBusy(true);
    setAiNote(aiMode === "generate" ? "Generating page…" : "Refining page…");
    try {
      const res = await fetch("/api/website/ai", {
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
      setVersions((v) => [version, ...v]);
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
        setVersions((v) => [saved, ...v]);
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
    <div className="website-editor">
      <div className="website-editor-bar">
        <a className="website-editor-back" href="#/website/wb-pages">
          ← Pages
        </a>
        <span className="website-editor-title">{title}</span>
        <span className="website-editor-status">{status}</span>
        <span className="website-editor-slug">/{props.pageSlug}</span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn"
          onClick={() => {
            // Fresh snapshot of the live page text each time the panel
            // opens, so the SEO check scores what is on the canvas now.
            if (!showSeo) setSeoText(extractPuckSeoText(dataRef.current));
            setShowSeo((s) => !s);
          }}
        >
          SEO
        </button>
        <button type="button" className="btn" onClick={() => setShowBlocks((s) => !s)}>
          Blocks ({blockTypes.length})
        </button>
        <button type="button" className="btn" onClick={() => setShowVersions((s) => !s)}>
          Versions ({versions.length})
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

      {showSeo ? (
        <div className="website-editor-versions" data-testid="website-editor-seo">
          <PostSeoPanel targetId={props.pageId} bodyText={seoText.bodyText} headings={seoText.headings} images={seoText.images} />
        </div>
      ) : null}

      {showBlocks ? (
        <div className="website-editor-versions" data-testid="website-editor-blocks">
          <h3>Blocks in order</h3>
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
        </div>
      ) : null}

      {showVersions ? (
        <div className="website-editor-versions">
          <h3>Versions</h3>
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
                </li>
              ))}
            </ul>
          )}
          <p className="website-editor-note">
            Every AI change and manual save creates a version. Restoring is one click and is itself undoable.
          </p>
        </div>
      ) : null}

      <div className="website-editor-canvas">
        <WebsiteJobsProvider jobs={props.jobs}>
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
        </WebsiteJobsProvider>
      </div>
    </div>
  );
}
