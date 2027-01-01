import {readFileSync} from 'node:fs'
// VERSION is packaged with the running server. No environment override or UI literal.
const version=readFileSync(new URL('./VERSION',import.meta.url),'utf8').trim()
const match=/^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(version)
if(!match)throw Error('invalid_release_version')
export const runtimeVersion=Object.freeze({version,line:match[1]+'.'+match[2],channel:match[4]?'preview':'stable_build'})
