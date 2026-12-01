import React, { useState } from 'react';
import { StoredAnswer, StoredAnswerCategory } from '../../core/models';
import { repository } from '../../core/storage/repository';
import { Plus, Trash2, Sparkles, Pencil, Check, X, ListFilter, CheckCircle2 } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { Label } from '../../components/ui/label';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '../../components/ui/card';
import { findBestOptionMatch } from '../../core/dropdownResolver';

const DROPDOWN_PRESETS = [
  {
    label: 'Work Auth (Yes)',
    patterns: ['Are you legally authorized to work in the United States?', 'Authorized to work in this country', 'Work authorization eligibility'],
    answer: 'Yes',
    category: 'eligibility' as StoredAnswerCategory,
    autoFill: false
  },
  {
    label: 'Visa Sponsorship (No)',
    patterns: ['Will you now or in the future require visa sponsorship?', 'Do you require sponsorship?', 'Require immigration sponsorship'],
    answer: 'No',
    category: 'eligibility' as StoredAnswerCategory,
    autoFill: false
  },
  {
    label: 'Degree (Bachelor)',
    patterns: ['Highest level of education completed?', 'Degree level', 'What degree have you earned?'],
    answer: "Bachelor's Degree",
    category: 'logistics' as StoredAnswerCategory,
    autoFill: true
  },
  {
    label: 'Phone Type (Mobile)',
    patterns: ['Phone Device Type', 'Phone type', 'Primary phone type'],
    answer: 'Mobile',
    category: 'logistics' as StoredAnswerCategory,
    autoFill: true
  },
  {
    label: 'Referral (LinkedIn)',
    patterns: ['How did you hear about this role?', 'Where did you find this job posting?', 'Referral source'],
    answer: 'LinkedIn',
    category: 'other' as StoredAnswerCategory,
    autoFill: true
  }
];

interface Props {
  answers: StoredAnswer[];
  onUpdate: () => void;
}

export const AnswersEditor: React.FC<Props> = ({ answers, onUpdate }) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [isAdding, setIsAdding] = useState(false);
  const [newQuestion, setNewQuestion] = useState('');
  const [newAnswer, setNewAnswer] = useState('');
  const [newCategory, setNewCategory] = useState<StoredAnswerCategory>('other');
  const [newAutoFill, setNewAutoFill] = useState(false);
  const [testOptions, setTestOptions] = useState('');

  const testCandidates = testOptions
    ? testOptions
        .split(/[,;\n]/)
        .map((t, idx) => ({ text: t.trim(), value: t.trim(), index: idx }))
        .filter((c) => Boolean(c.text))
    : [];

  const testResult = testCandidates.length > 0 && newAnswer.trim()
    ? findBestOptionMatch(testCandidates, newAnswer)
    : null;

  // Editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPatterns, setEditPatterns] = useState('');
  const [editAnswer, setEditAnswer] = useState('');
  const [editCategory, setEditCategory] = useState<StoredAnswerCategory>('other');
  const [editAutoFill, setEditAutoFill] = useState(false);

  const filteredAnswers = selectedCategory === 'all'
    ? answers
    : answers.filter((a) => a.category === selectedCategory);

  const handleToggleAutoFill = async (answer: StoredAnswer) => {
    if ((answer.category === 'eligibility' || answer.category === 'demographic') && !answer.autoFill) {
      if (!confirm('Warning: Auto-filling legal eligibility or demographic answers is not recommended without review. Are you sure you want to enable autofill for this answer?')) {
        return;
      }
    }
    await repository.upsertAnswer({ ...answer, autoFill: !answer.autoFill });
    onUpdate();
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this stored answer?')) return;
    await repository.deleteAnswer(id);
    onUpdate();
  };

  const handleCreate = async () => {
    if (!newQuestion.trim() || !newAnswer.trim()) {
      alert('Please fill out both the question phrasing and the answer.');
      return;
    }

    const patterns = newQuestion
      .split('\n')
      .map((p) => p.trim())
      .filter(Boolean);

    await repository.upsertAnswer({
      id: crypto.randomUUID(),
      questionPatterns: patterns,
      category: newCategory,
      answer: newAnswer.trim(),
      autoFill: newAutoFill
    });

    setIsAdding(false);
    setNewQuestion('');
    setNewAnswer('');
    setNewCategory('other');
    setNewAutoFill(false);
    onUpdate();
  };

  const startEdit = (ans: StoredAnswer) => {
    setEditingId(ans.id);
    setEditPatterns(ans.questionPatterns.join('\n'));
    setEditAnswer(ans.answer);
    setEditCategory(ans.category);
    setEditAutoFill(ans.autoFill);
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const handleSaveEdit = async (id: string) => {
    if (!editPatterns.trim() || !editAnswer.trim()) {
      alert('Please fill out both the question phrasing and the answer.');
      return;
    }

    const patterns = editPatterns
      .split('\n')
      .map((p) => p.trim())
      .filter(Boolean);

    await repository.upsertAnswer({
      id,
      scope: answers.find(answer => answer.id === id)?.scope,
      questionPatterns: patterns,
      category: editCategory,
      answer: editAnswer.trim(),
      autoFill: editAutoFill
    });

    setEditingId(null);
    onUpdate();
  };

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <select className="answer-category" aria-label="Filter saved answers by category" value={selectedCategory} onChange={e => setSelectedCategory(e.target.value)}>
          <option value="all">All categories</option>
          {['eligibility', 'demographic', 'motivation', 'logistics', 'other'].map(category => (
            <option key={category} value={category}>{category.charAt(0).toUpperCase() + category.slice(1)}</option>
          ))}
        </select>

        <Button
          size="sm"
          onClick={() => setIsAdding(true)}
          className="gap-1.5 text-xs font-medium"
        >
          <Plus className="h-3.5 w-3.5" /> Add Answer
        </Button>
      </div>

      {/* Add Card */}
      {isAdding && (
        <Card className="border-border bg-card shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">New Stored Answer</CardTitle>
            <CardDescription>
              Provide patterns or questions Odos should match against, and the default response.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Quick Dropdown Presets */}
            <div className="space-y-1.5 pb-2">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-medium">
                <ListFilter className="h-3.5 w-3.5 text-blue-500" />
                <span>Quick Dropdown Presets:</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DROPDOWN_PRESETS.map((preset) => (
                  <Button
                    key={preset.label}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 text-[11px] px-2"
                    onClick={() => {
                      setNewQuestion(preset.patterns.join('\n'));
                      setNewAnswer(preset.answer);
                      setNewCategory(preset.category);
                      setNewAutoFill(preset.autoFill);
                    }}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="new-question">Question Patterns (one per line)</Label>
                <Textarea
                  id="new-question"
                  rows={3}
                  value={newQuestion}
                  onChange={(e) => setNewQuestion(e.target.value)}
                  placeholder="e.g. How did you hear about this role?&#10;Where did you find this position?"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-answer">Stored Answer</Label>
                <Textarea
                  id="new-answer"
                  rows={3}
                  value={newAnswer}
                  onChange={(e) => setNewAnswer(e.target.value)}
                  placeholder="e.g. Company Website / Careers page"
                />
              </div>
            </div>

            {/* Dropdown Match Simulator */}
            <div className="rounded-lg border border-border/80 bg-muted/30 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium">
                <span className="flex items-center gap-1.5 text-foreground">
                  <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                  Test Dropdown Selection:
                </span>
                <span className="text-[10px] text-muted-foreground">Checks semantic synonyms & options</span>
              </div>
              <input
                type="text"
                placeholder="Paste sample dropdown options (e.g. Yes; No; Other; Select one)"
                value={testOptions}
                onChange={(e) => setTestOptions(e.target.value)}
                className="w-full h-7 rounded border border-input bg-background px-2 text-xs text-foreground"
              />
              {testResult && (
                <div className="text-[11px] flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium pt-0.5">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Selected: &quot;{testResult.candidate.text}&quot; (Score: {Math.round(testResult.score * 100)}% via {testResult.strategy})</span>
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between pt-2 gap-4 border-t border-border/60">
              <div className="flex items-center gap-4">
                <div className="space-y-1">
                  <Label htmlFor="new-category" className="text-[11px]">Category</Label>
                  <select
                    id="new-category"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as StoredAnswerCategory)}
                    className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer"
                  >
                    <option value="eligibility">Eligibility</option>
                    <option value="demographic">Demographic</option>
                    <option value="motivation">Motivation</option>
                    <option value="logistics">Logistics</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div className="flex items-center space-x-2 pt-4">
                  <input
                    type="checkbox"
                    id="newAutofill"
                    checked={newAutoFill}
                    onChange={(e) => setNewAutoFill(e.target.checked)}
                    className="h-4 w-4 rounded border-input bg-background text-zinc-950 focus:ring-1 focus:ring-ring cursor-pointer"
                  />
                  <Label htmlFor="newAutofill" className="cursor-pointer text-xs font-normal">
                    Auto-fill without requiring manual review
                  </Label>
                </div>
              </div>

              <div className="flex items-center gap-2 self-end sm:self-auto">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setIsAdding(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  onClick={handleCreate}
                >
                  Save Answer
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Answers List */}
      {filteredAnswers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-10 text-center">
          <p className="text-xs text-muted-foreground italic">No stored answers found for this category.</p>
        </div>
      ) : (
        <div className="answer-list">
          {filteredAnswers.map((ans) => {
            const isEditing = editingId === ans.id;

            if (isEditing) {
              return (
                <Card key={ans.id} className="border-border bg-card shadow-sm">
                  <CardHeader className="flex flex-row items-center justify-between pb-3">
                    <CardTitle className="text-xs font-semibold">Editing Answer</CardTitle>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={cancelEdit}
                      className="h-6 w-6 text-muted-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label className="text-[11px]">Question Patterns (one per line)</Label>
                        <Textarea
                          rows={3}
                          value={editPatterns}
                          onChange={(e) => setEditPatterns(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-[11px]">Stored Answer</Label>
                        <Textarea
                          rows={3}
                          value={editAnswer}
                          onChange={(e) => setEditAnswer(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between pt-2 gap-4 border-t border-border/60">
                      <div className="flex items-center gap-4">
                        <div className="space-y-1">
                          <Label className="text-[11px]">Category</Label>
                          <select
                            value={editCategory}
                            onChange={(e) => setEditCategory(e.target.value as StoredAnswerCategory)}
                            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer"
                          >
                            <option value="eligibility">Eligibility</option>
                            <option value="demographic">Demographic</option>
                            <option value="motivation">Motivation</option>
                            <option value="logistics">Logistics</option>
                            <option value="other">Other</option>
                          </select>
                        </div>

                        <div className="flex items-center space-x-2 pt-4">
                          <input
                            type="checkbox"
                            id={`editAutofill_${ans.id}`}
                            checked={editAutoFill}
                            onChange={(e) => setEditAutoFill(e.target.checked)}
                            className="h-4 w-4 rounded border-input bg-background text-zinc-950 focus:ring-1 focus:ring-ring cursor-pointer"
                          />
                          <Label htmlFor={`editAutofill_${ans.id}`} className="cursor-pointer text-xs font-normal">
                            Auto-fill without requiring manual review
                          </Label>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end sm:self-auto">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={cancelEdit}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => handleSaveEdit(ans.id)}
                          className="gap-1"
                        >
                          <Check className="h-3.5 w-3.5" /> Save Changes
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            }

            return (
              <article key={ans.id} className="answer-record">
                <div className="min-w-0">
                  <h2>{ans.questionPatterns[0]}</h2>
                  <p>{ans.answer || 'No answer set'}</p>
                  <small>{ans.scope ? (ans.scope.kind === 'employer' ? ans.scope.key : 'This application') : 'All employers'}</small>
                  {ans.questionPatterns.length > 1 && <details className="answer-patterns">
                    <summary>Other question wordings</summary>
                    <ul>{ans.questionPatterns.slice(1).map((pattern, index) => <li key={index}>{pattern}</li>)}</ul>
                  </details>}
                </div>
                <div className="answer-actions">
                  <select aria-label={'How to use the answer for ' + ans.questionPatterns[0]} className="answer-mode"
                    value={ans.autoFill ? 'auto' : 'review'} onChange={() => handleToggleAutoFill(ans)}>
                    <option value="review">Review first</option><option value="auto">Autofill</option>
                  </select>
                  <Button variant="ghost" size="icon" onClick={() => startEdit(ans)} aria-label={'Edit ' + ans.questionPatterns[0]}><Pencil size={15} /></Button>
                  <Button variant="ghost" size="icon" onClick={() => handleDelete(ans.id)} aria-label={'Delete ' + ans.questionPatterns[0]}><Trash2 size={15} /></Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
