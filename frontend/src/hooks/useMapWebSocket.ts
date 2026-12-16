import { useEffect, useRef } from 'react';
import { runtimeConfig } from '@/config/runtime';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import type { MapCommand, ModelAsset } from '@/types/domain';

export function useMapWebSocket(models: ModelAsset[]) {
  const setConnectionStatus = useWorkstationStore(s => s.setConnectionStatus);
  const setToast = useWorkstationStore(s => s.setToast);
  const modelsRef = useRef(models);

  // Keep the latest catalog available to message handlers without reconnecting
  // the WebSocket every time the query result gets a new array identity.
  useEffect(() => {
    modelsRef.current = models;
  }, [models]);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer: number | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;

      setConnectionStatus('connecting');
      socket = new WebSocket(`${runtimeConfig.wsBaseUrl.replace(/\/$/, '')}/ws/map`);

      socket.onopen = () => setConnectionStatus('connected');
      socket.onmessage = async event => {
        try {
          const command = JSON.parse(event.data) as MapCommand;
          if (command.action === 'connected') return;
          await CesiumManager.instance?.applyCommand(command, modelsRef.current);
        } catch (error) {
          setToast({ type: 'error', message: `External map command failed: ${String(error)}` });
        }
      };
      socket.onerror = () => setConnectionStatus('disconnected');
      socket.onclose = () => {
        setConnectionStatus('disconnected');
        if (!closed) timer = window.setTimeout(connect, 2500);
      };
    };

    connect();

    return () => {
      closed = true;
      if (timer !== null) window.clearTimeout(timer);
      socket?.close();
    };
  }, [setConnectionStatus, setToast]);
}
