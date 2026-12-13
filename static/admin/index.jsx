import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Code,
  CodeBlock,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  Toggle,
  xcss
} from '@forge/react';
import { invoke } from '@forge/bridge';

const surfaceCard = xcss({
  backgroundColor: 'elevation.surface.raised',
  padding: 'space.250',
  borderRadius: 'border.radius.200',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width'
});

const subtlePanel = xcss({
  backgroundColor: 'elevation.surface.sunken',
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width'
});

function formatTimestamp(iso) {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function AdminApp() {
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState(null);
  const [busyAction, setBusyAction] = useState('');

  // Overview / UIM registration selectors
  const [selectedProject, setSelectedProject] = useState(null);
  const [selectedIssueType, setSelectedIssueType] = useState(null);

  // JQL Preview state
  const [jqlDays, setJqlDays] = useState('5');
  const [jqlPreview, setJqlPreview] = useState(null);

  // New Automation Rule form
  const [ruleName, setRuleName] = useState('');
  const [ruleTrigger, setRuleTrigger] = useState({ label: 'Issue Updated', value: 'avi:jira:updated:issue' });
  const [ruleProject, setRuleProject] = useState('*');
  const [ruleIssueType, setRuleIssueType] = useState('*');
  const [ruleActionType, setRuleActionType] = useState({ label: 'Add Label', value: 'add_label' });
  const [ruleActionValue, setRuleActionValue] = useState('automated-triage');
  const [testIssueKey, setTestIssueKey] = useState('');
  const [testRuleOutput, setTestRuleOutput] = useState(null);

  // New Behaviour Rule form
  const [behName, setBehName] = useState('');
  const [behIssueType, setBehIssueType] = useState('Bug');
  const [behFieldId, setBehFieldId] = useState('description');
  const [behHelperText, setBehHelperText] = useState('');
  const [behRequired, setBehRequired] = useState(true);
  const [behHidden, setBehHidden] = useState(false);

  // New Scheduled Job form
  const [jobName, setJobName] = useState('');
  const [jobJql, setJobJql] = useState('status = "In Progress" AND updated <= -5d ORDER BY updated ASC');
  const [jobActionType, setJobActionType] = useState({ label: 'Comment & Stamp Meta', value: 'comment_and_stamp' });
  const [jobLabel, setJobLabel] = useState('stale-review');
  const [staleRunOutput, setStaleRunOutput] = useState(null);

  // Script Console state
  const [consoleMode, setConsoleMode] = useState({ label: 'Jira Expression (Native Eval)', value: 'jira-expression' });
  const [consoleIssueKey, setConsoleIssueKey] = useState('');
  const [consoleInput, setConsoleInput] = useState(
    'issue.description != null && issue.description.plainText.length >= 10'
  );
  const [consoleResult, setConsoleResult] = useState(null);

  // Secrets Vault form
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [secretDesc, setSecretDesc] = useState('');
  const [secretScope, setSecretScope] = useState({ label: 'All Modules', value: 'all' });

  const loadDashboard = async () => {
    setLoading(true);
    try {
      const data = await invoke('getDashboardState');
      setState(data);
      if (data.projects?.length && !selectedProject) {
        const first = data.projects[0];
        setSelectedProject({ label: `${first.key} — ${first.name}`, value: first.id, key: first.key });
      }
      if (data.issueTypes?.length && !selectedIssueType) {
        const bug = data.issueTypes.find((t) => t.name.toLowerCase() === 'bug') || data.issueTypes[0];
        setSelectedIssueType({ label: bug.name, value: bug.id, name: bug.name });
      }
    } catch (err) {
      setBanner({ appearance: 'error', title: 'Failed to load dashboard', text: err.message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, []);

  const projectOptions = useMemo(
    () =>
      (state?.projects || []).map((p) => ({
        label: `${p.key} — ${p.name}`,
        value: p.id,
        key: p.key
      })),
    [state?.projects]
  );

  const issueTypeOptions = useMemo(
    () =>
      (state?.issueTypes || []).map((t) => ({
        label: t.name,
        value: t.id,
        name: t.name
      })),
    [state?.issueTypes]
  );

  const runAction = async (key, fn) => {
    setBusyAction(key);
    setBanner(null);
    try {
      await fn();
    } catch (err) {
      setBanner({ appearance: 'error', title: 'Action failed', text: err.message || String(err) });
    } finally {
      setBusyAction('');
    }
  };

  const handleRegisterUim = () =>
    runAction('register-uim', async () => {
      const res = await invoke('registerUimContext', {
        projectId: selectedProject?.value || null,
        projectKey: selectedProject?.key || '*',
        issueTypeId: selectedIssueType?.value || null,
        issueTypeName: selectedIssueType?.name || 'Bug',
        viewTypes: ['GIC', 'IssueView', 'IssueTransition']
      });
      setState((prev) => ({ ...prev, uimStatus: res.uimStatus }));
      setBanner({
        appearance: 'success',
        title: 'UIM Context Registered',
        text: `Registered jira:uiModifications context ${res.created?.id} for ${selectedProject?.key || 'All'} / ${selectedIssueType?.name || 'Bug'}.`
      });
    });

  const handleDeleteUim = (id) =>
    runAction(`del-uim-${id}`, async () => {
      const res = await invoke('deleteUimContext', { id });
      setState((prev) => ({ ...prev, uimStatus: res.uimStatus }));
      setBanner({ appearance: 'information', title: 'UIM Context Removed', text: `Deleted UIM registration ${id}.` });
    });

  const handleRunStaleCheck = (dryRun = false) =>
    runAction(dryRun ? 'stale-dry' : 'stale-run', async () => {
      const res = await invoke('runStaleCheckNow', { dryRun });
      setStaleRunOutput(res);
      setBanner({
        appearance: 'success',
        title: dryRun ? 'Stale Check Dry-Run Complete' : 'Stale Check Complete',
        text: `Checked ${res.checked} issue(s): ${dryRun ? 'would ping' : 'pinged'} ${res.pinged}, skipped ${res.skippedCooldown} within 24h cooldown.`
      });
      await loadDashboard();
    });

  const handlePreviewJql = () =>
    runAction('preview-jql', async () => {
      const res = await invoke('previewJql', { days: jqlDays });
      setJqlPreview(res);
    });

  const handleAddAutomationRule = () =>
    runAction('add-rule', async () => {
      const actions =
        ruleActionType.value === 'comment'
          ? [{ type: 'comment', body: ruleActionValue }]
          : [{ type: 'add_label', label: ruleActionValue }];

      const res = await invoke('saveAutomationRule', {
        rule: {
          name: ruleName.trim(),
          enabled: true,
          trigger: ruleTrigger.value,
          conditions: {
            projectKey: ruleProject.trim() || '*',
            issueType: ruleIssueType.trim() || '*'
          },
          actions
        }
      });
      setState((prev) => ({ ...prev, automationRules: res.automationRules }));
      setRuleName('');
      setBanner({ appearance: 'success', title: 'Automation rule saved', text: 'Rule is now active in Forge KVS.' });
    });

  const handleAddBehaviourRule = () =>
    runAction('add-beh', async () => {
      const res = await invoke('saveBehaviourRule', {
        rule: {
          name: behName.trim(),
          enabled: true,
          projectKey: '*',
          issueType: behIssueType.trim() || 'Bug',
          viewType: 'GIC',
          fieldId: behFieldId.trim() || 'description',
          required: behRequired,
          hidden: behHidden,
          readOnly: false,
          helperText: behHelperText.trim()
        }
      });
      setState((prev) => ({ ...prev, behaviourRules: res.behaviourRules }));
      setBehName('');
      setBehHelperText('');
      setBanner({ appearance: 'success', title: 'Behaviour rule saved', text: 'UIM client will apply this rule on next screen load.' });
    });

  const handleAddScheduledJob = () =>
    runAction('add-job', async () => {
      const res = await invoke('saveScheduledJob', {
        job: {
          name: jobName.trim(),
          enabled: true,
          interval: 'day',
          staleDays: 5,
          cooldownHours: 24,
          jql: jobJql.trim(),
          actionType: jobActionType.value,
          label: jobLabel.trim()
        }
      });
      setState((prev) => ({ ...prev, scheduledJobs: res.jobs }));
      setJobName('');
      setBanner({ appearance: 'success', title: 'Scheduled job saved', text: 'Job stored in Forge KVS.' });
    });

  const handleRunConsole = () =>
    runAction('run-console', async () => {
      if (consoleMode.value === 'jira-expression') {
        const res = await invoke('evalJiraExpression', {
          expression: consoleInput,
          issueKey: consoleIssueKey.trim() || undefined
        });
        setConsoleResult(res);
      } else {
        const res = await invoke('runPlaybook', { playbookJson: consoleInput });
        setConsoleResult(res);
      }
    });

  const handleSaveSecret = () =>
    runAction('save-secret', async () => {
      const res = await invoke('saveVaultSecret', {
        name: secretName,
        value: secretValue,
        description: secretDesc,
        scope: secretScope.value
      });
      setState((prev) => ({ ...prev, vaultSecrets: res.vaultSecrets }));
      setSecretName('');
      setSecretValue('');
      setSecretDesc('');
      setBanner({
        appearance: 'success',
        title: 'Secret encrypted & stored',
        text: `Stored ${res.saved.name} via @forge/kvs encrypted secret storage. Value is write-only.`
      });
    });

  const handleDeleteSecret = (name) =>
    runAction(`del-secret-${name}`, async () => {
      const res = await invoke('deleteVaultSecret', { name });
      setState((prev) => ({ ...prev, vaultSecrets: res.vaultSecrets }));
      setBanner({ appearance: 'information', title: 'Secret deleted', text: `Removed ${name} from Vault.` });
    });

  if (loading && !state) {
    return (
      <Box padding="space.400">
        <Inline space="space.150" alignBlock="center">
          <Spinner size="medium" />
          <Text>Loading ScriptRunner-Lite Showcase control center...</Text>
        </Inline>
      </Box>
    );
  }

  const uimRegistered = Boolean(state?.uimStatus?.registered);

  const moduleTableHead = {
    cells: [
      { key: 'category', content: 'ScriptRunner Capability' },
      { key: 'key', content: 'Immutable Module Key' },
      { key: 'forgeModule', content: 'Forge Module' },
      { key: 'trigger', content: 'Trigger / Entry' },
      { key: 'status', content: 'Last Run Status' }
    ]
  };

  const moduleTableRows = (state?.modules || []).map((mod) => ({
    key: mod.key,
    cells: [
      { key: 'category', content: mod.category },
      { key: 'key', content: <Code>{mod.key}</Code> },
      { key: 'forgeModule', content: <Lozenge appearance="inprogress">{mod.forgeModule}</Lozenge> },
      { key: 'trigger', content: mod.trigger },
      {
        key: 'status',
        content: mod.lastRun ? (
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={mod.lastRun.status === 'error' ? 'removed' : 'success'}>
              {mod.lastRun.status}
            </Lozenge>
            <Text>{mod.lastRun.summary}</Text>
          </Inline>
        ) : (
          <Lozenge appearance="default">Ready</Lozenge>
        )
      }
    ]
  }));

  return (
    <Box padding="space.300">
      <Stack space="space.300">
        <Inline spread="space-between" alignBlock="center">
          <Stack space="space.050">
            <Heading as="h1">ScriptRunner-Lite Showcase (ScriptForge)</Heading>
            <Text>
              Native Atlassian Forge replacement for ScriptRunner for Jira Cloud — connected via shared{' '}
              <Code>properties/showcase.meta</Code> and <Code>@forge/kvs</Code>.
            </Text>
          </Stack>
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={uimRegistered ? 'success' : 'moved'}>
              {uimRegistered ? `UIM Registered (${state?.uimStatus?.count || 1})` : 'UIM Not Registered'}
            </Lozenge>
            <Button onClick={loadDashboard} isLoading={loading}>
              Refresh
            </Button>
          </Inline>
        </Inline>

        {banner && (
          <SectionMessage appearance={banner.appearance} title={banner.title}>
            <Text>{banner.text}</Text>
          </SectionMessage>
        )}

        <Tabs id="scriptforge-admin-tabs">
          <TabList>
            <Tab>Overview &amp; Modules</Tab>
            <Tab>Listeners &amp; Automations</Tab>
            <Tab>Behaviours (UIM)</Tab>
            <Tab>Workflows</Tab>
            <Tab>Scheduled Jobs</Tab>
            <Tab>Enhanced Search</Tab>
            <Tab>Script Console</Tab>
            <Tab>Secrets Vault</Tab>
          </TabList>

          {/* TAB 1: OVERVIEW */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Quick Actions &amp; UIM Context Registration</Heading>
                    <Inline space="space.200" alignBlock="end">
                      <Box>
                        <Label labelFor="uim-project-select">Project</Label>
                        <Select
                          inputId="uim-project-select"
                          options={projectOptions}
                          value={selectedProject}
                          onChange={setSelectedProject}
                          placeholder="Select project..."
                        />
                      </Box>
                      <Box>
                        <Label labelFor="uim-type-select">Issue Type</Label>
                        <Select
                          inputId="uim-type-select"
                          options={issueTypeOptions}
                          value={selectedIssueType}
                          onChange={setSelectedIssueType}
                          placeholder="Select issue type..."
                        />
                      </Box>
                      <Button
                        appearance="primary"
                        isLoading={busyAction === 'register-uim'}
                        onClick={handleRegisterUim}
                      >
                        Register UIM Context
                      </Button>
                      <Button
                        appearance="default"
                        isLoading={busyAction === 'stale-run'}
                        onClick={() => handleRunStaleCheck(false)}
                      >
                        Run stale check now
                      </Button>
                      <Button
                        appearance="subtle"
                        isLoading={busyAction === 'stale-dry'}
                        onClick={() => handleRunStaleCheck(true)}
                      >
                        Dry-run stale check
                      </Button>
                    </Inline>
                  </Stack>
                </Box>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Live Rule &amp; Module Inventory</Heading>
                    <DynamicTable head={moduleTableHead} rows={moduleTableRows} />
                  </Stack>
                </Box>

                {staleRunOutput && (
                  <Box xcss={subtlePanel}>
                    <Stack space="space.100">
                      <Heading as="h4">Latest Stale Check Output</Heading>
                      <CodeBlock language="json" text={JSON.stringify(staleRunOutput, null, 2)} />
                    </Stack>
                  </Box>
                )}

                <Box xcss={surfaceCard}>
                  <Stack space="space.100">
                    <Heading as="h3">Recent Execution Audit Log</Heading>
                    {!(state?.auditLog || []).length ? (
                      <Text>No execution events recorded yet. Trigger a listener, console script, or stale check to populate logs.</Text>
                    ) : (
                      (state.auditLog || []).slice(0, 10).map((entry) => (
                        <Inline key={entry.id} space="space.150" alignBlock="center">
                          <Lozenge appearance={entry.status === 'error' ? 'removed' : 'success'}>
                            {entry.module}
                          </Lozenge>
                          {entry.issueKey && <Code>{entry.issueKey}</Code>}
                          <Text>{entry.details}</Text>
                          <Text>{formatTimestamp(entry.timestamp)}</Text>
                        </Inline>
                      ))
                    )}
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 2: LISTENERS & AUTOMATIONS */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Configured Event Listeners &amp; Automation Rules</Heading>
                    {(state?.automationRules || []).map((rule) => (
                      <Box key={rule.id} xcss={subtlePanel}>
                        <Inline spread="space-between" alignBlock="center">
                          <Stack space="space.050">
                            <Inline space="space.100" alignBlock="center">
                              <Heading as="h4">{rule.name}</Heading>
                              <Lozenge appearance={rule.enabled ? 'success' : 'default'}>
                                {rule.enabled ? 'ENABLED' : 'PAUSED'}
                              </Lozenge>
                              <Code>{rule.trigger}</Code>
                              {rule.builtIn && <Lozenge appearance="inprogress">BUILT-IN</Lozenge>}
                            </Inline>
                            <Text>
                              Project: {rule.conditions?.projectKey || '*'} | Issue Type:{' '}
                              {rule.conditions?.issueType || '*'} | Actions:{' '}
                              {(rule.actions || []).map((a) => a.type).join(', ')}
                            </Text>
                          </Stack>
                          <Inline space="space.100">
                            <Button
                              onClick={() =>
                                runAction(`toggle-rule-${rule.id}`, async () => {
                                  const res = await invoke('toggleAutomationRule', { id: rule.id });
                                  setState((prev) => ({ ...prev, automationRules: res.automationRules }));
                                })
                              }
                            >
                              {rule.enabled ? 'Disable' : 'Enable'}
                            </Button>
                            {!rule.builtIn && (
                              <Button
                                appearance="danger"
                                onClick={() =>
                                  runAction(`del-rule-${rule.id}`, async () => {
                                    const res = await invoke('deleteAutomationRule', { id: rule.id });
                                    setState((prev) => ({ ...prev, automationRules: res.automationRules }));
                                  })
                                }
                              >
                                Delete
                              </Button>
                            )}
                          </Inline>
                        </Inline>
                      </Box>
                    ))}
                  </Stack>
                </Box>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Create Custom Automation / Listener Rule</Heading>
                    <Inline space="space.150">
                      <Box>
                        <Label labelFor="rule-name">Rule Name</Label>
                        <Textfield
                          id="rule-name"
                          value={ruleName}
                          onChange={(e) => setRuleName(e.target.value)}
                          placeholder="e.g. Tag High-Priority Stories"
                        />
                      </Box>
                      <Box>
                        <Label labelFor="rule-trigger">Jira Event Trigger</Label>
                        <Select
                          inputId="rule-trigger"
                          value={ruleTrigger}
                          onChange={setRuleTrigger}
                          options={[
                            { label: 'Issue Created (avi:jira:created:issue)', value: 'avi:jira:created:issue' },
                            { label: 'Issue Updated (avi:jira:updated:issue)', value: 'avi:jira:updated:issue' },
                            { label: 'Issue Commented (avi:jira:commented:issue)', value: 'avi:jira:commented:issue' }
                          ]}
                        />
                      </Box>
                    </Inline>
                    <Inline space="space.150">
                      <Box>
                        <Label labelFor="rule-project">Project Key (* for all)</Label>
                        <Textfield id="rule-project" value={ruleProject} onChange={(e) => setRuleProject(e.target.value)} />
                      </Box>
                      <Box>
                        <Label labelFor="rule-type">Issue Type (* for all)</Label>
                        <Textfield id="rule-type" value={ruleIssueType} onChange={(e) => setRuleIssueType(e.target.value)} />
                      </Box>
                      <Box>
                        <Label labelFor="rule-action">Action</Label>
                        <Select
                          inputId="rule-action"
                          value={ruleActionType}
                          onChange={setRuleActionType}
                          options={[
                            { label: 'Add Label', value: 'add_label' },
                            { label: 'Post Comment', value: 'comment' }
                          ]}
                        />
                      </Box>
                      <Box>
                        <Label labelFor="rule-action-val">Label / Comment Text</Label>
                        <Textfield
                          id="rule-action-val"
                          value={ruleActionValue}
                          onChange={(e) => setRuleActionValue(e.target.value)}
                        />
                      </Box>
                    </Inline>
                    <Inline space="space.150" alignBlock="end">
                      <Button
                        appearance="primary"
                        isLoading={busyAction === 'add-rule'}
                        isDisabled={!ruleName.trim()}
                        onClick={handleAddAutomationRule}
                      >
                        Save Listener Rule
                      </Button>
                      <Box>
                        <Label labelFor="test-rule-issue">Dry-run built-in escalation on Issue Key</Label>
                        <Textfield
                          id="test-rule-issue"
                          value={testIssueKey}
                          onChange={(e) => setTestIssueKey(e.target.value)}
                          placeholder="e.g. OPS-3"
                        />
                      </Box>
                      <Button
                        isDisabled={!testIssueKey.trim()}
                        onClick={() =>
                          runAction('test-rule', async () => {
                            const res = await invoke('testAutomationRule', {
                              ruleId: 'builtin-high-priority-escalation',
                              issueKey: testIssueKey.trim().toUpperCase(),
                              dryRun: true
                            });
                            setTestRuleOutput(res);
                          })
                        }
                      >
                        Dry-Run Test
                      </Button>
                    </Inline>
                    {testRuleOutput && <CodeBlock language="json" text={JSON.stringify(testRuleOutput, null, 2)} />}
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 3: BEHAVIOURS (UIM) */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <SectionMessage appearance="information" title="Jira Cloud UI Modifications Context Model">
                  <Text>
                    Up to 5 <Code>jira:uiModifications</Code> apps can run simultaneously per{' '}
                    <Code>(project, issueType, viewType)</Code> context in asynchronous order. Register contexts below via Jira&apos;s Forge-only UIM REST API.
                  </Text>
                </SectionMessage>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Active Registered UIM Contexts</Heading>
                    {!(state?.uimStatus?.modifications || []).length ? (
                      <Text>No UIM contexts registered yet. Use the Overview tab to register a project &amp; issue type context.</Text>
                    ) : (
                      state.uimStatus.modifications.map((mod) => (
                        <Box key={mod.id} xcss={subtlePanel}>
                          <Inline spread="space-between" alignBlock="center">
                            <Stack space="space.050">
                              <Heading as="h4">{mod.name}</Heading>
                              <Text>ID: {mod.id} | Contexts: {(mod.contexts || []).length}</Text>
                            </Stack>
                            <Button
                              appearance="danger"
                              isLoading={busyAction === `del-uim-${mod.id}`}
                              onClick={() => handleDeleteUim(mod.id)}
                            >
                              Unregister
                            </Button>
                          </Inline>
                        </Box>
                      ))
                    )}
                  </Stack>
                </Box>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Dynamic Field Behaviour Rules</Heading>
                    {(state?.behaviourRules || []).map((rule) => (
                      <Box key={rule.id} xcss={subtlePanel}>
                        <Inline spread="space-between" alignBlock="center">
                          <Stack space="space.050">
                            <Inline space="space.100" alignBlock="center">
                              <Heading as="h4">{rule.name}</Heading>
                              <Lozenge appearance={rule.enabled ? 'success' : 'default'}>
                                {rule.enabled ? 'ACTIVE' : 'DISABLED'}
                              </Lozenge>
                              <Code>{rule.issueType}</Code>
                              <Code>{rule.fieldId}</Code>
                              {rule.required && <Lozenge appearance="removed">REQUIRED</Lozenge>}
                              {rule.hidden && <Lozenge appearance="moved">HIDDEN</Lozenge>}
                            </Inline>
                            <Text>{rule.helperText || 'Applies field constraints on Jira screens.'}</Text>
                          </Stack>
                          <Inline space="space.100">
                            <Button
                              onClick={() =>
                                runAction(`toggle-beh-${rule.id}`, async () => {
                                  const res = await invoke('toggleBehaviourRule', { id: rule.id });
                                  setState((prev) => ({ ...prev, behaviourRules: res.behaviourRules }));
                                })
                              }
                            >
                              {rule.enabled ? 'Disable' : 'Enable'}
                            </Button>
                            {!rule.builtIn && (
                              <Button
                                appearance="danger"
                                onClick={() =>
                                  runAction(`del-beh-${rule.id}`, async () => {
                                    const res = await invoke('deleteBehaviourRule', { id: rule.id });
                                    setState((prev) => ({ ...prev, behaviourRules: res.behaviourRules }));
                                  })
                                }
                              >
                                Delete
                              </Button>
                            )}
                          </Inline>
                        </Inline>
                      </Box>
                    ))}
                  </Stack>
                </Box>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Add Field Behaviour Rule</Heading>
                    <Inline space="space.150">
                      <Box>
                        <Label labelFor="beh-name">Rule Name</Label>
                        <Textfield id="beh-name" value={behName} onChange={(e) => setBehName(e.target.value)} placeholder="e.g. Require Labels on Incidents" />
                      </Box>
                      <Box>
                        <Label labelFor="beh-type">Issue Type</Label>
                        <Textfield id="beh-type" value={behIssueType} onChange={(e) => setBehIssueType(e.target.value)} />
                      </Box>
                      <Box>
                        <Label labelFor="beh-field">Field ID</Label>
                        <Textfield id="beh-field" value={behFieldId} onChange={(e) => setBehFieldId(e.target.value)} />
                      </Box>
                    </Inline>
                    <Box>
                      <Label labelFor="beh-helper">Helper Prompt / Field Description</Label>
                      <Textfield id="beh-helper" value={behHelperText} onChange={(e) => setBehHelperText(e.target.value)} placeholder="Displayed below the field on the Jira form..." />
                    </Box>
                    <Inline space="space.200" alignBlock="center">
                      <Toggle id="beh-req" isChecked={behRequired} onChange={() => setBehRequired((v) => !v)} />
                      <Text>Required</Text>
                      <Toggle id="beh-hid" isChecked={behHidden} onChange={() => setBehHidden((v) => !v)} />
                      <Text>Hidden</Text>
                      <Button appearance="primary" isDisabled={!behName.trim()} isLoading={busyAction === 'add-beh'} onClick={handleAddBehaviourRule}>
                        Add Behaviour Rule
                      </Button>
                    </Inline>
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 4: WORKFLOWS */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Declarative Workflow Validators &amp; Conditions</Heading>
                    <Text>
                      Add these modules to any company-managed project workflow transition via Project Settings → Workflows → Edit.
                    </Text>
                    <Box xcss={subtlePanel}>
                      <Stack space="space.050">
                        <Inline space="space.100" alignBlock="center">
                          <Lozenge appearance="inprogress">VALIDATOR</Lozenge>
                          <Heading as="h4">Require resolution note</Heading>
                          <Code>require-resolution-note</Code>
                        </Inline>
                        <CodeBlock language="javascript" text="issue.description != null && issue.description.plainText.length >= 10" />
                      </Stack>
                    </Box>
                    <Box xcss={subtlePanel}>
                      <Stack space="space.050">
                        <Inline space="space.100" alignBlock="center">
                          <Lozenge appearance="inprogress">VALIDATOR</Lozenge>
                          <Heading as="h4">Require Root Cause metadata</Heading>
                          <Code>require-showcase-meta-root-cause</Code>
                        </Inline>
                        <CodeBlock
                          language="javascript"
                          text="issue.properties['showcase.meta'] != null && issue.properties['showcase.meta'].rootCauseSummary != null && issue.properties['showcase.meta'].rootCauseSummary.length >= 5"
                        />
                      </Stack>
                    </Box>
                    <Box xcss={subtlePanel}>
                      <Stack space="space.050">
                        <Inline space="space.100" alignBlock="center">
                          <Lozenge appearance="moved">CONDITION</Lozenge>
                          <Heading as="h4">Require issue assignee</Heading>
                          <Code>require-assignee-condition</Code>
                        </Inline>
                        <CodeBlock language="javascript" text="issue.assignee != null" />
                      </Stack>
                    </Box>
                  </Stack>
                </Box>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Post Function Configuration (stamp-closed-date)</Heading>
                    <Text>
                      Runs asynchronously after a workflow transition commits (cannot roll back transitions; errors are logged to the audit stream).
                    </Text>
                    <Inline space="space.200" alignBlock="center">
                      <Toggle
                        id="pf-comment"
                        isChecked={Boolean(state?.postFunctionConfig?.postAuditComment)}
                        onChange={() =>
                          runAction('pf-cfg', async () => {
                            const next = {
                              ...state.postFunctionConfig,
                              postAuditComment: !state.postFunctionConfig?.postAuditComment
                            };
                            const res = await invoke('savePostFunctionConfig', next);
                            setState((prev) => ({ ...prev, postFunctionConfig: res.postFunctionConfig }));
                          })
                        }
                      />
                      <Text>Post audit comment on transition</Text>
                      <Toggle
                        id="pf-subtask"
                        isChecked={Boolean(state?.postFunctionConfig?.createFollowUpSubtask)}
                        onChange={() =>
                          runAction('pf-cfg-sub', async () => {
                            const next = {
                              ...state.postFunctionConfig,
                              createFollowUpSubtask: !state.postFunctionConfig?.createFollowUpSubtask
                            };
                            const res = await invoke('savePostFunctionConfig', next);
                            setState((prev) => ({ ...prev, postFunctionConfig: res.postFunctionConfig }));
                          })
                        }
                      />
                      <Text>Create follow-up verification Sub-task</Text>
                    </Inline>
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 5: SCHEDULED JOBS */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Inline spread="space-between" alignBlock="center">
                      <Heading as="h3">Scheduled Escalation Services</Heading>
                      <Button appearance="primary" isLoading={busyAction === 'stale-run'} onClick={() => handleRunStaleCheck(false)}>
                        Run daily-stale-check now
                      </Button>
                    </Inline>
                    {(state?.scheduledJobs || []).map((job) => (
                      <Box key={job.id} xcss={subtlePanel}>
                        <Inline spread="space-between" alignBlock="center">
                          <Stack space="space.050">
                            <Inline space="space.100" alignBlock="center">
                              <Heading as="h4">{job.name}</Heading>
                              <Lozenge appearance={job.enabled ? 'success' : 'default'}>
                                {job.enabled ? 'SCHEDULED' : 'PAUSED'}
                              </Lozenge>
                              <Code>interval: {job.interval}</Code>
                            </Inline>
                            <Text>JQL: {job.jql}</Text>
                          </Stack>
                          <Inline space="space.100">
                            <Button
                              onClick={() =>
                                runAction(`run-job-${job.id}`, async () => {
                                  const res = await invoke('runCustomScheduledJob', { id: job.id, dryRun: false });
                                  setStaleRunOutput(res);
                                  setBanner({ appearance: 'success', title: `Executed ${job.name}`, text: 'See output panel below.' });
                                })
                              }
                            >
                              Run Now
                            </Button>
                            <Button
                              onClick={() =>
                                runAction(`toggle-job-${job.id}`, async () => {
                                  const res = await invoke('toggleScheduledJob', { id: job.id });
                                  setState((prev) => ({ ...prev, scheduledJobs: res.jobs }));
                                })
                              }
                            >
                              {job.enabled ? 'Pause' : 'Enable'}
                            </Button>
                          </Inline>
                        </Inline>
                      </Box>
                    ))}
                  </Stack>
                </Box>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Add Custom Scheduled Job</Heading>
                    <Inline space="space.150">
                      <Box>
                        <Label labelFor="job-name">Job Name</Label>
                        <Textfield id="job-name" value={jobName} onChange={(e) => setJobName(e.target.value)} placeholder="e.g. Stale Bug Escalation" />
                      </Box>
                      <Box>
                        <Label labelFor="job-action">Action</Label>
                        <Select
                          inputId="job-action"
                          value={jobActionType}
                          onChange={setJobActionType}
                          options={[
                            { label: 'Comment & Stamp Meta', value: 'comment_and_stamp' },
                            { label: 'Add Label', value: 'add_label' }
                          ]}
                        />
                      </Box>
                      <Box>
                        <Label labelFor="job-label">Label (if Add Label)</Label>
                        <Textfield id="job-label" value={jobLabel} onChange={(e) => setJobLabel(e.target.value)} />
                      </Box>
                    </Inline>
                    <Box>
                      <Label labelFor="job-jql">Target JQL Filter</Label>
                      <Textfield id="job-jql" value={jobJql} onChange={(e) => setJobJql(e.target.value)} />
                    </Box>
                    <Button appearance="primary" isDisabled={!jobName.trim() || !jobJql.trim()} isLoading={busyAction === 'add-job'} onClick={handleAddScheduledJob}>
                      Save Scheduled Job
                    </Button>
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 6: ENHANCED SEARCH */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Enhanced Search JQL Function Preview</Heading>
                    <Text>
                      Installed JQL functions: <Code>showcaseStaleIssues(days)</Code>,{' '}
                      <Code>issuesWithShowcaseMeta(field)</Code>,{' '}
                      <Code>linkedIssuesOfQuery(subquery)</Code>,{' '}
                      <Code>subtasksOfQuery(subquery)</Code>.
                    </Text>
                    <Inline space="space.150" alignBlock="end">
                      <Box>
                        <Label labelFor="jql-days">Stale threshold (days, 1..90)</Label>
                        <Textfield id="jql-days" value={jqlDays} onChange={(e) => setJqlDays(e.target.value)} />
                      </Box>
                      <Button appearance="primary" isLoading={busyAction === 'preview-jql'} onClick={handlePreviewJql}>
                        Execute showcaseStaleIssues(&quot;{jqlDays}&quot;)
                      </Button>
                    </Inline>

                    {jqlPreview && (
                      <Stack space="space.150">
                        <Inline space="space.150" alignBlock="center">
                          <Lozenge appearance="inprogress">{jqlPreview.total} MATCHED</Lozenge>
                          <Code>{jqlPreview.jqlExpression}</Code>
                          <Text>→</Text>
                          <Code>{jqlPreview.resolvedJql}</Code>
                        </Inline>
                        {jqlPreview.issues.map((item) => (
                          <Box key={item.key} xcss={subtlePanel}>
                            <Stack space="space.100">
                              <Inline space="space.100" alignBlock="center">
                                <Lozenge appearance="inprogress">{item.key}</Lozenge>
                                <Heading as="h4">{item.summary}</Heading>
                                <Lozenge appearance="moved">{item.status}</Lozenge>
                                <Lozenge appearance="removed">{item.priority}</Lozenge>
                              </Inline>
                              <CodeBlock language="json" text={JSON.stringify(item.showcaseMeta, null, 2)} />
                            </Stack>
                          </Box>
                        ))}
                      </Stack>
                    )}
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 7: SCRIPT CONSOLE */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Interactive Script Console</Heading>
                    <Text>
                      Run native Jira Expressions via <Code>/rest/api/3/expression/eval</Code> or execute safe Admin Playbooks (bulk label, bulk comment with Vault interpolation, metadata stamping).
                    </Text>
                    <Inline space="space.150">
                      <Box>
                        <Label labelFor="console-mode">Execution Engine</Label>
                        <Select
                          inputId="console-mode"
                          value={consoleMode}
                          onChange={setConsoleMode}
                          options={[
                            { label: 'Jira Expression (Native Eval)', value: 'jira-expression' },
                            { label: 'Admin Playbook (JSON DSL)', value: 'playbook' }
                          ]}
                        />
                      </Box>
                      {consoleMode.value === 'jira-expression' && (
                        <Box>
                          <Label labelFor="console-issue">Context Issue Key</Label>
                          <Textfield
                            id="console-issue"
                            value={consoleIssueKey}
                            onChange={(e) => setConsoleIssueKey(e.target.value)}
                            placeholder="e.g. OPS-3"
                          />
                        </Box>
                      )}
                    </Inline>

                    <Inline space="space.100">
                      {(state?.consoleSnippets || []).map((snip) => (
                        <Button
                          key={snip.id}
                          appearance="subtle"
                          onClick={() => {
                            setConsoleMode(
                              snip.mode === 'playbook'
                                ? { label: 'Admin Playbook (JSON DSL)', value: 'playbook' }
                                : { label: 'Jira Expression (Native Eval)', value: 'jira-expression' }
                            );
                            setConsoleInput(snip.mode === 'playbook' ? snip.playbook : snip.expression);
                          }}
                        >
                          Load: {snip.name}
                        </Button>
                      ))}
                    </Inline>

                    <Box>
                      <Label labelFor="console-editor">Expression / Playbook Input</Label>
                      <TextArea
                        id="console-editor"
                        value={consoleInput}
                        onChange={(e) => setConsoleInput(e.target.value)}
                      />
                    </Box>

                    <Inline space="space.100">
                      <Button appearance="primary" isLoading={busyAction === 'run-console'} onClick={handleRunConsole}>
                        Run Script
                      </Button>
                    </Inline>

                    {consoleResult && (
                      <Box xcss={subtlePanel}>
                        <Stack space="space.100">
                          <Inline space="space.100" alignBlock="center">
                            <Lozenge appearance={consoleResult.ok ? 'success' : 'removed'}>
                              {consoleResult.ok ? 'SUCCESS' : 'ERROR'}
                            </Lozenge>
                            <Text>Elapsed: {consoleResult.elapsedMs}ms</Text>
                          </Inline>
                          <CodeBlock language="json" text={JSON.stringify(consoleResult, null, 2)} />
                        </Stack>
                      </Box>
                    )}
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 8: SECRETS VAULT */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.250">
                <SectionMessage appearance="information" title="Forge Encrypted Secrets Vault">
                  <Text>
                    Secret values are encrypted at rest via <Code>kvs.setSecret()</Code> inside Atlassian&apos;s security boundary and are never returned to the browser. Reference secrets server-side using <Code>{'{{vault.SECRET_NAME}}'}</Code>.
                  </Text>
                </SectionMessage>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Store or Rotate Secret</Heading>
                    <Inline space="space.150">
                      <Box>
                        <Label labelFor="sec-name">Secret Key (UPPER_SNAKE)</Label>
                        <Textfield
                          id="sec-name"
                          value={secretName}
                          onChange={(e) => setSecretName(e.target.value)}
                          placeholder="SLACK_WEBHOOK_TOKEN"
                        />
                      </Box>
                      <Box>
                        <Label labelFor="sec-val">Secret Value (write-only)</Label>
                        <Textfield
                          id="sec-val"
                          type="password"
                          value={secretValue}
                          onChange={(e) => setSecretValue(e.target.value)}
                          placeholder="Enter secret value..."
                        />
                      </Box>
                      <Box>
                        <Label labelFor="sec-scope">Scope</Label>
                        <Select
                          inputId="sec-scope"
                          value={secretScope}
                          onChange={setSecretScope}
                          options={[
                            { label: 'All Modules', value: 'all' },
                            { label: 'Automations Only', value: 'automations' },
                            { label: 'Script Console Only', value: 'console' }
                          ]}
                        />
                      </Box>
                    </Inline>
                    <Box>
                      <Label labelFor="sec-desc">Description</Label>
                      <Textfield
                        id="sec-desc"
                        value={secretDesc}
                        onChange={(e) => setSecretDesc(e.target.value)}
                        placeholder="Used by escalation notifications and console playbooks"
                      />
                    </Box>
                    <Button
                      appearance="primary"
                      isDisabled={!secretName.trim() || !secretValue}
                      isLoading={busyAction === 'save-secret'}
                      onClick={handleSaveSecret}
                    >
                      Save Encrypted Secret
                    </Button>
                  </Stack>
                </Box>

                <Box xcss={surfaceCard}>
                  <Stack space="space.150">
                    <Heading as="h3">Stored Secrets ({(state?.vaultSecrets || []).length})</Heading>
                    {!(state?.vaultSecrets || []).length ? (
                      <Text>No secrets stored yet.</Text>
                    ) : (
                      state.vaultSecrets.map((sec) => (
                        <Box key={sec.name} xcss={subtlePanel}>
                          <Inline spread="space-between" alignBlock="center">
                            <Stack space="space.050">
                              <Inline space="space.100" alignBlock="center">
                                <Code>{sec.name}</Code>
                                <Lozenge appearance="inprogress">{sec.scope}</Lozenge>
                                <Code>{sec.maskedPreview}</Code>
                              </Inline>
                              <Text>
                                {sec.description || 'No description'} • Updated: {formatTimestamp(sec.updatedAt)}
                              </Text>
                            </Stack>
                            <Button
                              appearance="danger"
                              isLoading={busyAction === `del-secret-${sec.name}`}
                              onClick={() => handleDeleteSecret(sec.name)}
                            >
                              Delete
                            </Button>
                          </Inline>
                        </Box>
                      ))
                    )}
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>
      </Stack>
    </Box>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <AdminApp />
  </React.StrictMode>
);
