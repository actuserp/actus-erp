import path from "node:path";
import fs from "node:fs";
import {createHash} from "node:crypto";
import {verifyBackupManifest} from "../src/lib/hosted-lab.ts";

// A trusted digest is supplied separately from the restored directory.
export async function verifyStorage(root, files, digest, required) {
  if(!root || !Array.isArray(files) || !digest || !verifyBackupManifest(files,digest).ok)
    throw Error("Provide a verified storage manifest, digest and restored uploads directory.");
  const expected=new Map(files.map(f=>[f.name,f]));
  for(const {name,size} of required){
    if(!expected.has(name) || (size!=null && size!==expected.get(name).size))
      throw Error("A referenced object is absent or has a different size.");
  }
  const directory=fs.realpathSync(root);
  for(const {name,size,sha256} of files){
    if(name.split(/[\\/]/).some(s=>!s || s==="." || s===".." || s.includes(":")))throw Error("Invalid object name.");
    const file=fs.realpathSync(path.resolve(directory,name));
    const rel=path.relative(directory,file);
    if(!rel || rel.startsWith("..") || path.isAbsolute(rel) || !fs.statSync(file).isFile())throw Error("Invalid storage location.");
    const hash=createHash("sha256");
    let count=0;
    for await(const chunk of fs.createReadStream(file)){hash.update(chunk);count+=chunk.length;}
    if(count!==size || hash.digest("hex")!==sha256.toLowerCase())throw Error("Restored file does not match backup bytes.");
  }
  return {objects:files.length,digest,verified:true};
}
