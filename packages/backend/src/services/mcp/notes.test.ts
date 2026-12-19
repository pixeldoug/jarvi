import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
import { markdownToTiptapDoc } from '../../utils/markdownToTiptapDoc';
import { createNote as createDocument, deleteNote, updateNote as editDocument } from '../noteService';
import { FREE_LIMITS, getUsage } from '../planService';
import {
  createNote, listNotes, listNoteVersions, noteSteps, pinNote, readNote, readNoteVersion,
  restoreNoteVersion, updateNote,
} from './notes';

const locale = 'pt-BR';
const user = 'ana';
const other = 'rui';
const read = (id: string) => readNote(user, id, 0, locale);
const change = (id: string, expected_updated_at: string, append: string) =>
  updateNote(user, id, { expected_updated_at, append }, locale);

describe('MCP private notes', () => {
  before(async () => {
    process.env.DATABASE_URL = 'sqlite::memory:';
    delete process.env.JARVI_FORCE_PLAN;
    await initializeDatabase();
    for (const id of [user, other, 'free']) {
      await getDatabase().run(
        'INSERT INTO users (id,email,name,password,subscription_status) VALUES (?,?,?,?,?)',
        [id, id + '@jarvi.test', id, 'x', id === 'free' ? 'none' : 'active'],
      );
    }
  });
  after(async () => { await getDatabase().close(); });

  it('creates from title or Markdown, searches the body beyond the preview and pages both results and text', async () => {
    const titleOnly = await createNote(user, { title: '  REUNIÃO  ' }, locale);
    assert.equal(titleOnly.title, 'REUNIÃO');
    const content = 'a'.repeat(11_999) + '🎉 **Reunião**';
    const note = await createNote(user, { content }, locale);
    const first = await read(note.id);
    assert.equal(first.next_offset, 11_999);
    const last = await readNote(user, note.id, first.next_offset, locale);
    assert.equal(last.content[0] + last.content[1], '🎉');
    assert.equal(first.content + last.content, content);
    assert.equal(last.next_offset, null);
    const pin = await pinNote(user, titleOnly.id, true);
    assert.equal(pin.pinned, true);
    assert.deepEqual(await pinNote(user, titleOnly.id, true), pin);
    const page = await listNotes(user, { query: 'reunião', limit: 1 }, locale);
    assert.equal(page.notes[0].id, titleOnly.id);
    assert.equal(page.notes[0].pinned, true);
    assert.equal(page.next_offset, 1);
    const more = await listNotes(user, { query: 'REUNIÃO', offset: 1 }, locale);
    assert.deepEqual(more.notes.map((item) => item.id), [note.id]);
    assert.equal(more.next_offset, null);
    assert.equal((await pinNote(user, titleOnly.id, false)).pinned, false);
    assert.equal((await pinNote(user, titleOnly.id, false)).pinned, false);
  });

  it('validates before charging quota; refuses a sixth free note', async () => {
    for (const [body, key] of [
      [{ title: '   ', content: '\n' }, 'noteRequired'],
      [{ title: 'a'.repeat(201) }, 'noteTitleTooLong'],
      [{ content: 'a'.repeat(50_001) }, 'noteTooLong'],
      [{ content: '[unsafe](data:text/plain;base64,AAAA)' }, 'noteInvalidContent'],
    ] as const) {
      await assert.rejects(createNote('free', body, locale), { key: 'errors.mcp.' + key });
    }
    assert.equal((await getUsage('free')).note, 0);
    for (let i = 0; i < FREE_LIMITS.note; i++) await createNote('free', { title: 'N' + i }, locale);
    await assert.rejects(createNote('free', { title: 'extra' }, locale), { key: 'errors.mcp.noteQuota' });
    assert.equal((await listNotes('free', {}, locale)).notes.length, FREE_LIMITS.note);
  });

  it('keeps malformed legacy file data out of previews and searches', async () => {
    const note = await createDocument(user, { title: 'Legacy', content: '{"_attachments":[{"data":"file-secret"' });
    const result = await listNotes(user, {}, locale);
    assert.equal(result.notes.find((row) => row.id === note.id)?.preview, '');
    assert.deepEqual((await listNotes(user, { query: 'file-secret' }, locale)).notes, []);
    await assert.rejects(read(note.id), { key: 'errors.mcp.noteInvalidContent' });
  });

  it('reads legacy link labels without leaking the target or rewriting unidentified steps', async () => {
    const content = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'Telefone', marks: [{ type: 'link', attrs: { href: 'tel:+55110000' } }] },
      { type: 'text', text: ' e recibo', marks: [{ type: 'link', attrs: { href: 'data:application/pdf;base64,AAAA' } }] },
    ] }] });
    const note = await createDocument(user, { title: 'Contatos', content });
    const summary = JSON.stringify(markdownToTiptapDoc('- [ ] Ligar'));
    const db = getDatabase();
    await db.run('UPDATE notes SET summary = ? WHERE id = ?', [summary, note.id]);
    const result = await read(note.id);
    assert.equal(result.content, 'Telefone e recibo');
    assert.doesNotMatch(JSON.stringify(result), /tel:|base64/);
    assert.deepEqual(result.next_steps, []);
    assert.match(result.next_steps_warning!, /Abra a nota/);
    assert.match((await readNote(user, note.id, 0, 'en-US')).next_steps_warning!, /Open the note/);
    await assert.rejects(change(note.id, result.updated_at, 'Extra'), { key: 'errors.mcp.noteInvalidContent' });
    assert.deepEqual(await db.get('SELECT content, summary FROM notes WHERE id = ?', [note.id]), { content, summary });
    assert.deepEqual((await listNoteVersions(user, note.id)).versions, []);
  });

  it('isolates damaged rich text and never searches inside an attachment', async () => {
    const note = await createDocument(other, { title: 'Damaged' });
    const db = getDatabase();
    for (const child of [null, { type: 'attachmentRef', content: [{ type: 'text', text: 'hidden-value' }] }]) {
      const content = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [child] }] });
      await db.run('UPDATE notes SET content = ? WHERE id = ?', [content, note.id]);
      assert.equal((await listNotes(other, {}, locale)).notes[0].preview, '');
      assert.deepEqual((await listNotes(other, { query: 'hidden-value' }, locale)).notes, []);
      await assert.rejects(readNote(other, note.id, 0, locale), { key: 'errors.mcp.noteInvalidContent' });
      await assert.rejects(updateNote(other, note.id, {
        expected_updated_at: note.updated_at, append: 'Extra',
      }, locale), { key: 'errors.mcp.noteInvalidContent' });
    }
    assert.equal((await listNoteVersions(other, note.id)).versions.length, 0);
  });

  it('paginates across batches without splitting emojis or returning hidden text', async () => {
    const group = 'Prévia paginada';
    const ids = [];
    for (let i = 0; i < 8; i++) {
      const note = await createNote(other, { title: group + i, content: 'a'.repeat(158) + '🎉 fim' }, locale);
      ids.push(note.id);
    }
    const first = await listNotes(other, { query: group, limit: 5 }, locale);
    assert.equal(first.next_offset, 5);
    const second = await listNotes(other, { query: group, limit: 5, offset: first.next_offset }, locale);
    assert.equal(second.next_offset, null);
    const all = [...first.notes, ...second.notes];
    assert.deepEqual(all.map(n => n.id).sort(), ids.sort());
    for (const note of all) assert.equal(note.preview, 'a'.repeat(158) + '…');
  });

  it('never returns attachments, transcripts or raw summaries; history preserves rich nodes and currently attached files', async () => {
    const doc = {
      type: 'doc',
      _attachments: [{ id: 'file', previewData: 'private-file' }],
      content: [
        ...markdownToTiptapDoc('## Pauta').content,
        { type: 'image', attrs: { src: 'private-image' } },
        { type: 'paragraph', content: [{ type: 'attachmentRef', attrs: { id: 'file', label: 'private-label' } }] },
      ],
    };
    const note = await createDocument(user, { title: 'Ata', content: JSON.stringify(doc) });
    const summary = markdownToTiptapDoc('private-summary\n- [ ] Ligar');
    summary.content[1].content![0].attrs = { stepId: 'step-0001' };
    await editDocument(note.id, { summary: JSON.stringify(summary), category: 'Equipe', note_date: '2026-12-09' });
    const db = getDatabase();
    await db.run(
      'INSERT INTO note_transcript_segments (id,note_id,user_id,seq,text,recorded_at) VALUES (?,?,?,?,?,?)',
      ['segment', note.id, user, 1, 'private-transcript', new Date().toISOString()],
    );
    const first = await read(note.id);
    assert.equal(first.category, 'Equipe');
    assert.equal(first.note_date, '2026-12-09');
    assert.deepEqual(first.next_steps, [{ step_id: 'step-0001', text: 'Ligar' }]);
    assert.doesNotMatch(JSON.stringify(first), /private-/);
    assert.deepEqual((await listNotes(user, { query: 'private-' }, locale)).notes, []);
    const saved = await updateNote(user, note.id, {
      title: 'Nova ata', append: 'Conclusão', expected_updated_at: first.updated_at,
    }, locale);
    assert.match((await read(note.id)).content, /Conclusão/);
    const version = await readNoteVersion(user, note.id, saved.previous_version_id, 0, locale);
    assert.equal(version.title, 'Ata');
    assert.match(version.content, /## Pauta/);
    assert.doesNotMatch(JSON.stringify(version), /private-/);
    const raw = await db.get('SELECT content FROM note_mcp_versions WHERE id=?', [saved.previous_version_id]);
    assert.doesNotMatch(raw.content, /private-/);
    for (const bad of ['{"_attachments": ["secret"', 'broken file data']) {
      await db.run('UPDATE note_mcp_versions SET content = ? WHERE id = ?', [bad, version.version_id]);
      const invalid = { key: 'errors.mcp.noteInvalidContent' };
      await assert.rejects(readNoteVersion(user, note.id, version.version_id, 0, locale), invalid);
      await assert.rejects(restoreNoteVersion(user, note.id, version.version_id, saved.updated_at), invalid);
    }
    await db.run('UPDATE note_mcp_versions SET content = ? WHERE id = ?', [raw.content, version.version_id]);
    await assert.rejects(restoreNoteVersion(user, note.id, version.version_id, first.updated_at), { key: 'errors.mcp.noteConflict' });
    const restored = await restoreNoteVersion(user, note.id, version.version_id, saved.updated_at);
    assert.equal(restored.title, 'Ata');
    const row = await db.get('SELECT content, summary FROM notes WHERE id=?', [note.id]);
    assert.deepEqual(JSON.parse(row.content), doc);
    assert.deepEqual(JSON.parse(row.summary), summary);
    assert.equal((await listNoteVersions(user, note.id)).versions.length, 2);
    const undo = await readNoteVersion(user, note.id, restored.previous_version_id, 0, locale);
    assert.match(undo.content, /Conclusão/);
    await editDocument(note.id, { content: JSON.stringify(markdownToTiptapDoc('Different media')) });
    await assert.rejects(
      restoreNoteVersion(user, note.id, version.version_id, (await read(note.id)).updated_at),
      { key: 'errors.mcp.noteConflict' },
    );
  });

  it('replaces one literal text run, retaining marks and refusing ambiguous or empty changes atomically', async () => {
    const note = await createNote(user, { content: '**Alan** e Ana e Ana' }, locale);
    const expected_updated_at = note.updated_at;
    for (const from of ['Ana', 'Alan e Ana', 'missing', '']) {
      await assert.rejects(updateNote(user, note.id, {
        title: 'must not change', append: 'extra', replace: { from, to: 'Pat' }, expected_updated_at,
      }, locale), { key: 'errors.mcp.noteAmbiguousText' });
    }
    assert.equal((await read(note.id)).updated_at, note.updated_at);
    assert.equal((await listNoteVersions(user, note.id)).versions.length, 0);
    await updateNote(user, note.id, { replace: { from: 'Alan', to: 'Pat $&' }, expected_updated_at }, locale);
    assert.equal((await read(note.id)).content, '**Pat $&** e Ana e Ana');
  });

  it('rejects a second visible occurrence split across marks and preserves editor line breaks', async () => {
    const note = await createNote(user, { title: 'Texto' }, locale);
    const saved = await change(note.id, note.updated_at, '**Ana** e A**na** e **Bia**');
    const replace = (from: string, to: string) => updateNote(user, note.id, {
      expected_updated_at: saved.updated_at, replace: { from, to },
    }, locale);
    await assert.rejects(replace('Ana', 'Bia'), { key: 'errors.mcp.noteAmbiguousText' });
    await replace('Bia', 'r\r\ns');
    const row = await getDatabase().get('SELECT content FROM notes WHERE id = ?', [note.id]);
    const doc = JSON.parse(row.content);
    assert.equal(doc.content.length, 1);
    assert.deepEqual(doc.content[0].content.slice(-3), [
      { type: 'text', text: 'r', marks: [{ type: 'bold' }] },
      { type: 'hardBreak' },
      { type: 'text', text: 's', marks: [{ type: 'bold' }] },
    ]);
  });

  it('paginates saved next steps without including the raw summary', async () => {
    const note = await createNote(user, { title: 'Passos' }, locale);
    const summary = markdownToTiptapDoc(Array.from({ length: 31 }, (_, i) => '- [ ] Item ' + i).join('\n'));
    summary.content[0].content!.forEach((item, i) => { item.attrs = { stepId: 'step-id-' + i }; });
    await editDocument(note.id, { summary: JSON.stringify(summary) });
    const first = await read(note.id);
    assert.equal(first.next_steps_offset, 30);
    const last = await readNote(user, note.id, 0, locale, first.next_steps_offset);
    assert.deepEqual(last.next_steps, [{ step_id: 'step-id-30', text: 'Item 30' }]);
    assert.equal(last.next_steps_offset, null);
    assert.deepEqual(await noteSteps(user, note.id), first.next_steps.concat(last.next_steps));
    await assert.rejects(noteSteps(other, note.id), { key: 'errors.mcp.noteNotFound' });
  });

  it('rejects access by another account and excludes both sides of an active share from all tools', async () => {
    const original = await createNote(user, { title: 'Restrita' }, locale);
    const saved = await change(original.id, original.updated_at, 'original');
    const id = original.id;
    const blocked = async (who: string) => {
      const missing = { key: 'errors.mcp.noteNotFound' };
      assert.deepEqual((await listNotes(who, { query: 'Restrita' }, locale)).notes, []);
      await assert.rejects(readNote(who, id, 0, locale), missing);
      await assert.rejects(updateNote(who, id, { append: 'x', expected_updated_at: saved.updated_at }, locale), missing);
      await assert.rejects(pinNote(who, id, true), missing);
      await assert.rejects(pinNote(who, id, false), missing);
      await assert.rejects(listNoteVersions(who, id), missing);
      await assert.rejects(readNoteVersion(who, id, saved.previous_version_id, 0, locale), { key: 'errors.mcp.noteVersionNotFound' });
      await assert.rejects(restoreNoteVersion(who, id, saved.previous_version_id, saved.updated_at), missing);
    };
    await blocked(other);
    await getDatabase().run(
      'INSERT INTO note_shares (id,note_id,owner_id,shared_with_user_id,permission) VALUES (?,?,?,?,?)',
      ['share', id, user, other, 'write'],
    );
    await blocked(user);
    await blocked(other);
  });

  it('checks the version atomically, keeping exactly one snapshot for two racing appends', async () => {
    const note = await createDocument(user, { content: 'Legacy *literal*' });
    const results = await Promise.allSettled(['A', 'B'].map((s) => change(note.id, note.updated_at, s)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.find((r) => r.status === 'rejected')?.reason.key, 'errors.mcp.noteConflict');
    assert.equal((await listNoteVersions(user, note.id)).versions.length, 1);
    const current = await read(note.id);
    assert.match(current.content, /^Legacy \*literal\*\n\n[AB]$/);
    await assert.rejects(change(note.id, current.updated_at, '  '), { key: 'errors.mcp.noteNoChanges' });
  });

  it('rolls back edits on failed history writes, caps snapshots and removes them on deletion', async () => {
    const note = await createNote(user, { title: 'Original' }, locale);
    const db = getDatabase();
    await db.exec("CREATE TRIGGER refuse_history BEFORE INSERT ON note_mcp_versions BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    await assert.rejects(change(note.id, note.updated_at, 'not saved'), /blocked/);
    await db.exec('DROP TRIGGER refuse_history');
    assert.equal((await read(note.id)).content, '');
    let stamp = note.updated_at;
    for (let i = 0; i < 21; i++) stamp = (await change(note.id, stamp, 'extra')).updated_at;
    const history = await listNoteVersions(user, note.id);
    assert.equal(history.versions.length, 20);
    await deleteNote(note.id);
    assert.equal((await db.get('SELECT COUNT(*) as n FROM note_mcp_versions WHERE note_id=?', [note.id])).n, 0);
  });
});
