{{- define "pipoca-kyma.host" -}}
{{- if .Values.apiRule.host }}
{{- .Values.apiRule.host }}
{{- else }}
{{- (urlParse (required "pipoca.url is required, such as https://pipoca.<cluster domain>" .Values.pipoca.url)).hostname }}
{{- end }}
{{- end }}
