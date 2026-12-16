{{/*
One Ingress for the public (ingress) or internal (ingressInternal) values:
(dict "root" $ "cfg" <ingress values> "key" "ingress"|"ingressInternal" "suffix" "<name suffix>").
When services share a host, their paths join one rule: realtime, then copilot, then the app.
*/}}
{{- define "sim.ingress" -}}
{{- $root := .root -}}
{{- $cfg := .cfg -}}
{{- $key := .key -}}
{{- $suffix := .suffix -}}
{{- $appActive := $root.Values.app.enabled -}}
{{- $realtimeActive := $root.Values.realtime.enabled -}}
{{- $hasCopilotIngress := and $root.Values.copilot.enabled $cfg.copilot -}}
{{- $realtimeHost := include "sim.ingressRealtimeHost" $cfg -}}
{{- if and $appActive $realtimeActive }}
{{- include "sim.validateIngressRealtimePaths" (list $cfg $key) }}
{{- end }}
{{- $realtimeHasOwnRule := and $realtimeActive (or (not $appActive) (ne $realtimeHost (toString $cfg.app.host))) -}}
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ include "sim.fullname" $root }}-{{ $suffix }}
  namespace: {{ $root.Release.Namespace }}
  labels:
    {{- include "sim.labels" $root | nindent 4 }}
  {{- with $cfg.annotations }}
  annotations:
    {{- toYaml . | nindent 4 }}
  {{- end }}
spec:
  {{- if $cfg.className }}
  ingressClassName: {{ $cfg.className }}
  {{- end }}
  {{- if $cfg.tls.enabled }}
  tls:
    - hosts:
        {{- if $appActive }}
        - {{ $cfg.app.host | quote }}
        {{- end }}
        {{- if $realtimeHasOwnRule }}
        - {{ $realtimeHost | quote }}
        {{- end }}
        {{- if $hasCopilotIngress }}
          {{- $copilotHostCovered := false }}
          {{- if and $appActive (eq $cfg.copilot.host $cfg.app.host) }}
            {{- $copilotHostCovered = true }}
          {{- end }}
          {{- if and $realtimeHasOwnRule (eq $cfg.copilot.host $realtimeHost) }}
            {{- $copilotHostCovered = true }}
          {{- end }}
          {{- if not $copilotHostCovered }}
        - {{ $cfg.copilot.host | quote }}
          {{- end }}
        {{- end }}
      secretName: {{ $cfg.tls.secretName }}
  {{- end }}
  rules:
    {{- if $appActive }}
    - host: {{ $cfg.app.host | quote }}
      http:
        paths:
          {{- if and $realtimeActive (eq $realtimeHost (toString $cfg.app.host)) }}
          {{- range include "sim.ingressRealtimePaths" $cfg | fromYamlArray }}
          - path: {{ .path }}
            pathType: {{ .pathType }}
            backend:
              service:
                name: {{ include "sim.fullname" $root }}-realtime
                port:
                  number: {{ $root.Values.realtime.service.port }}
          {{- end }}
          {{- end }}
          {{- if and $hasCopilotIngress (eq $cfg.copilot.host $cfg.app.host) }}
          {{- range $cfg.copilot.paths }}
          - path: {{ .path }}
            pathType: {{ .pathType }}
            backend:
              service:
                name: {{ include "sim.fullname" $root }}-copilot
                port:
                  number: {{ $root.Values.copilot.server.service.port }}
          {{- end }}
          {{- end }}
          {{- range $cfg.app.paths }}
          - path: {{ .path }}
            pathType: {{ .pathType }}
            backend:
              service:
                name: {{ include "sim.fullname" $root }}-app
                port:
                  number: {{ $root.Values.app.service.port }}
          {{- end }}
    {{- end }}
    {{- if $realtimeHasOwnRule }}
    - host: {{ $realtimeHost | quote }}
      http:
        paths:
          {{- range include "sim.ingressRealtimePaths" $cfg | fromYamlArray }}
          - path: {{ .path }}
            pathType: {{ .pathType }}
            backend:
              service:
                name: {{ include "sim.fullname" $root }}-realtime
                port:
                  number: {{ $root.Values.realtime.service.port }}
          {{- end }}
          {{- if and $hasCopilotIngress (eq $cfg.copilot.host $realtimeHost) }}
          {{- range $cfg.copilot.paths }}
          - path: {{ .path }}
            pathType: {{ .pathType }}
            backend:
              service:
                name: {{ include "sim.fullname" $root }}-copilot
                port:
                  number: {{ $root.Values.copilot.server.service.port }}
          {{- end }}
          {{- end }}
    {{- end }}
    {{- if $hasCopilotIngress }}
      {{- $copilotServed := false }}
      {{- if and $appActive (eq $cfg.copilot.host $cfg.app.host) }}
        {{- $copilotServed = true }}
      {{- end }}
      {{- if and $realtimeHasOwnRule (eq $cfg.copilot.host $realtimeHost) }}
        {{- $copilotServed = true }}
      {{- end }}
      {{- if not $copilotServed }}
    - host: {{ $cfg.copilot.host | quote }}
      http:
        paths:
          {{- range $cfg.copilot.paths }}
          - path: {{ .path }}
            pathType: {{ .pathType }}
            backend:
              service:
                name: {{ include "sim.fullname" $root }}-copilot
                port:
                  number: {{ $root.Values.copilot.server.service.port }}
          {{- end }}
      {{- end }}
    {{- end }}
{{- end }}
