'use client';

import {useEffect,useState} from 'react';

export const isBoolean=(value:unknown):value is boolean=>typeof value==='boolean';

export function useWorkspacePreference<T>(key:string|undefined,fallback:T,valid:(value:unknown)=>value is T) {
  const [stored,setStored]=useState<{key:string|undefined;value:T}>();

  useEffect(()=>{
    if (!key) return;
    try {
      const json=window.localStorage.getItem(key);
      if (json!==null) {
        const value:unknown=JSON.parse(json);
        if (valid(value)) setStored({key,value});
      }
    } catch {}
  },[key,valid]);

  function update(value:T) {
    setStored({key,value});
    if (key) {
      try {window.localStorage.setItem(key,JSON.stringify(value));}
      catch {}
    }
  }

  return [stored && stored.key===key?stored.value:fallback,update] as const;
}
