import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api, ApiError, type User } from "./api";

export function useMe() {
  return useQuery<User | null>({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return await api.me();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 5 * 60_000,
  });
}

export function useMeta() {
  return useQuery({ queryKey: ["meta"], queryFn: api.meta, staleTime: Infinity });
}

/** After login/logout, drop every cached query so one account never sees another's data. */
export function useSetSession() {
  const qc = useQueryClient();
  return useCallback(
    (user: User | null) => {
      qc.clear();
      qc.setQueryData(["me"], user);
    },
    [qc],
  );
}
