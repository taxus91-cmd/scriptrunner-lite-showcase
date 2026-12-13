import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  CodeBlock,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  xcss
} from '@forge/react';
import { invoke } from '@forge/bridge';

const cardStyle = xcss({
  backgroundColor: 'elevation.surface.sunken',
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width'
});

function IssueInspectorPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [rootCause, setRootCause] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await invoke('getIssueInspectorData');
      setData(res);
      setRootCause(res?.meta?.rootCauseSummary || '');
    } catch (err) {
      setFeedback({ appearance: 'error', text: err.message || 'Failed to load inspector data.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleSaveRootCause = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await invoke('updateRootCauseSummary', { rootCauseSummary: rootCause });
      setData((prev) => ({ ...prev, meta: res.meta }));
      setFeedback({ appearance: 'success', text: 'Saved rootCauseSummary to properties/showcase.meta.' });
    } catch (err) {
      setFeedback({ appearance: 'error', text: err.message || 'Failed to update rootCauseSummary.' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>Loading ScriptForge metadata...</Text>
      </Inline>
    );
  }

  if (!data || data.error) {
    return (
      <SectionMessage appearance="warning" title="Inspector unavailable">
        <Text>{data?.error || 'Could not load issue context.'}</Text>
      </SectionMessage>
    );
  }

  const validator = data.validators?.requireResolutionNote;
  const condition = data.validators?.requireAssigneeCondition;

  return (
    <Stack space="space.200">
      {feedback && (
        <SectionMessage appearance={feedback.appearance}>
          <Text>{feedback.text}</Text>
        </SectionMessage>
      )}

      <Box xcss={cardStyle}>
        <Stack space="space.150">
          <Heading as="h4">Workflow Readiness ({data.issueKey})</Heading>
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={validator?.passed ? 'success' : 'removed'}>
              {validator?.passed ? 'VALIDATOR PASS' : 'TRANSITION BLOCKED'}
            </Lozenge>
            <Text>
              require-resolution-note: description length {validator?.currentLength ?? 0} / {validator?.requiredLength ?? 10} chars
            </Text>
          </Inline>
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={condition?.passed ? 'success' : 'moved'}>
              {condition?.passed ? 'CONDITION PASS' : 'UNASSIGNED'}
            </Lozenge>
            <Text>
              require-assignee-condition: {condition?.assignee ? `Assigned to ${condition.assignee}` : 'No assignee set'}
            </Text>
          </Inline>
        </Stack>
      </Box>

      <Box xcss={cardStyle}>
        <Stack space="space.100">
          <Heading as="h4">Shared Property: properties/showcase.meta</Heading>
          <CodeBlock language="json" text={JSON.stringify(data.meta, null, 2)} />
        </Stack>
      </Box>

      <Box xcss={cardStyle}>
        <Stack space="space.100">
          <Label labelFor="root-cause-input">Root Cause Summary (stored in showcase.meta)</Label>
          <TextArea
            id="root-cause-input"
            value={rootCause}
            onChange={(e) => setRootCause(e.target.value)}
            placeholder="Summarize root cause or resolution notes..."
          />
          <Inline space="space.100">
            <Button appearance="primary" isLoading={saving} onClick={handleSaveRootCause}>
              Save Root Cause
            </Button>
            <Button onClick={load}>Refresh</Button>
          </Inline>
        </Stack>
      </Box>

      {Array.isArray(data.recentEvents) && data.recentEvents.length > 0 && (
        <Box xcss={cardStyle}>
          <Stack space="space.100">
            <Heading as="h4">Recent ScriptForge Events</Heading>
            {data.recentEvents.map((evt) => (
              <Inline key={evt.id} space="space.100" alignBlock="center">
                <Lozenge appearance={evt.status === 'error' ? 'removed' : 'inprogress'}>{evt.module}</Lozenge>
                <Text>{evt.details}</Text>
              </Inline>
            ))}
          </Stack>
        </Box>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <IssueInspectorPanel />
  </React.StrictMode>
);
