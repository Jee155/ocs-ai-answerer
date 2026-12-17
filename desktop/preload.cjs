'use strict';
const {contextBridge, ipcRenderer} = require('electron');
const allowed = new Set(['state','save','start','stop','test','models','codexLogin','codexStatus','codexOpenLogin','copyText','copyConfig','cache','clearCache','openData']);
contextBridge.exposeInMainWorld('desktop', Object.freeze({invoke(action,payload){
  if(!allowed.has(action)) return Promise.reject(new Error('未知操作'));
  return ipcRenderer.invoke('desktop:invoke',action,payload);
}}));
