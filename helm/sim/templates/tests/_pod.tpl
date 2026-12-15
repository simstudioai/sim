{{/*
helm test pods: the pod-level fields both test pods share (no restart, no
service account token, pull secrets, a restricted non-root security context,
and the scheduling the cron pods use: app.nodeSelector plus the top-level
affinity and tolerations).
Usage, under spec: {{- include "sim.tests.podSpec" . | nindent 2 }}
*/}}
{{- define "sim.tests.podSpec" -}}
restartPolicy: Never
automountServiceAccountToken: false
{{- with (.Values.tests.image.pullSecrets | default .Values.global.imagePullSecrets) }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
securityContext:
  runAsNonRoot: true
  runAsUser: 65534
  runAsGroup: 65534
  fsGroup: 65534
  seccompProfile:
    type: RuntimeDefault
{{- include "sim.nodeSelector" .Values.app }}
{{- include "sim.affinity" .Values }}
{{- include "sim.tolerations" .Values }}
{{- end }}

{{/*
helm test pods: a container's image, pull policy, and restricted security context.
Usage, under a container: {{- include "sim.tests.container" . | nindent 6 }}
*/}}
{{- define "sim.tests.container" -}}
image: {{ include "sim.image" (dict "imageRoot" .Values.tests.image "global" .Values.global "chartAppVersion" .Chart.AppVersion) }}
imagePullPolicy: {{ .Values.tests.image.pullPolicy }}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  runAsNonRoot: true
  runAsUser: 65534
  capabilities:
    drop:
      - ALL
{{- end }}
