// Build data-only packages from owner-defined fields. No executable source
// or business write permissions are inferred from a user's description.
export function composePersonalWidget(name: string, lines: string) {
  name = name.trim();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,48);
  if (slug.length < 2 || name.length > 80) throw new Error("Use a short name with at least two letters or numbers.");
  const fields = lines.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(line=>{
    const [raw, type="text", ...extra] = line.split(":").map(s=>s.trim());
    const key = raw.toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"");
    if (!key || key.length > 40 || raw.length > 80 || extra.length || !["text","number","date"].includes(type))
      throw new Error("Use one field per line, for example Supplier, Units:number or Due:date.");
    return {key:"f_"+key.slice(0,38),label:raw,kind:type};
  });
  if (!fields.length || fields.length > 16 || fields.length !== new Set(fields.map(f=>f.key)).size)
    throw new Error("Use one to sixteen distinct field names.");
  return {
    slug:"personal-"+slug, name, version:"1.0.0", category:"Forms", author:"Personal",
    icon:"doc", parentKey:"projects", description:"Private entries for " + name,
    permissions:["data:read-own","data:write-own","network:none"],
    blocks:[{type:"form",title:"New entry",fields},{type:"list",title:"Saved entries"}],
  };
}
