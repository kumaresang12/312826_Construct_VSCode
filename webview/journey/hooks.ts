/**
 * Shared hooks for journey node components.
 * @module webview/journey/hooks
 */

import { useCallback } from 'react';

/**
 * Extracts the `onAdd` callback and node ID from React Flow node data,
 * returning a stable click handler for the "add node" button.
 *
 * @param data - React Flow node data (must include `onAdd` and `_nodeId`)
 * @returns A memoized click handler; no-op if `onAdd` or `_nodeId` is missing
 */
export function useNodeAction(data: Record<string, unknown>): () => void {
  return useCallback(() => {
    const onAdd = data.onAdd as ((id: string) => void) | undefined;
    const nodeId = data._nodeId as string | undefined;
    if (onAdd && nodeId) onAdd(nodeId);
  }, [data]);
}

/**
 * Extracts the `onRemove` callback and node ID from React Flow node data,
 * returning a stable click handler for the "remove node" button.
 *
 * @param data - React Flow node data (must include `onRemove` and `_nodeId`)
 * @returns A memoized click handler; no-op if `onRemove` or `_nodeId` is missing
 */
export function useNodeRemoveAction(data: Record<string, unknown>): () => void {
  return useCallback(() => {
    const onRemove = data.onRemove as ((id: string) => void) | undefined;
    const nodeId = data._nodeId as string | undefined;
    if (onRemove && nodeId) onRemove(nodeId);
  }, [data]);
}

/**
 * Extracts the `onAddPhase` callback and node ID from React Flow node data,
 * returning a stable click handler for the "add phase" button on a PhaseNode.
 *
 * @param data - React Flow node data (must include `onAddPhase` and `_nodeId`)
 * @returns A memoized click handler; no-op if `onAddPhase` or `_nodeId` is missing
 */
export function usePhaseAddAction(data: Record<string, unknown>): () => void {
  return useCallback(() => {
    const onAddPhase = data.onAddPhase as ((id: string) => void) | undefined;
    const nodeId = data._nodeId as string | undefined;
    if (onAddPhase && nodeId) onAddPhase(nodeId);
  }, [data]);
}

/**
 * Extracts the `onRemovePhase` callback and node ID from React Flow node data,
 * returning a stable click handler for the "remove phase" button on a PhaseNode.
 *
 * @param data - React Flow node data (must include `onRemovePhase` and `_nodeId`)
 * @returns A memoized click handler; no-op if `onRemovePhase` or `_nodeId` is missing
 */
export function usePhaseRemoveAction(data: Record<string, unknown>): () => void {
  return useCallback(() => {
    const onRemovePhase = data.onRemovePhase as ((id: string) => void) | undefined;
    const nodeId = data._nodeId as string | undefined;
    if (onRemovePhase && nodeId) onRemovePhase(nodeId);
  }, [data]);
}

/**
 * Extracts the `onNodeClick` callback and node ID from React Flow node data,
 * returning a stable click handler for opening the node properties drawer.
 *
 * @param data - React Flow node data (must include `onNodeClick` and `_nodeId`)
 * @returns A memoized click handler; no-op if `onNodeClick` or `_nodeId` is missing
 */
export function useNodeClickAction(data: Record<string, unknown>): () => void {
  return useCallback(() => {
    const onNodeClick = data.onNodeClick as ((id: string) => void) | undefined;
    const nodeId = data._nodeId as string | undefined;
    if (onNodeClick && nodeId) onNodeClick(nodeId);
  }, [data]);
}
