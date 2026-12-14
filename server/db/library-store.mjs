const MAX_LIBRARY_BYTES = 64 * 1024 * 1024;

export function postgresLibraryStore(sql) {
  function scoped(account, action) {
    return sql.begin(async (tx) => {
      await tx`SELECT set_config('savor.account_id', ${account}, true)`;
      return action(tx);
    });
  }

  function lockLibrary(tx, account) {
    return tx`SELECT pg_advisory_xact_lock(hashtextextended(${'library:' + account}, 0))`;
  }

  return {
    catalog(account) {
      return scoped(account, async (tx) => {
        const [row] = await tx`
          SELECT coalesce((SELECT revision::text FROM savor.library_revisions WHERE owner_id = ${account}), '0') AS revision,
          coalesce((
            SELECT jsonb_agg(jsonb_build_object(
              'id', s.id, 'name', s.name, 'chapters', coalesce((
                SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.ordinal)
                FROM savor.chapters c WHERE c.study_id = s.id
              ), '[]')
            ) ORDER BY s.created_at, s.id)
            FROM savor.studies s WHERE s.owner_id = ${account}
          ), '[]') AS studies
        `;
        return row;
      });
    },
    messages(account) {
      return scoped(account, async (tx) => {
        const items = await tx`
          SELECT id, title, body, created_at, read_at IS NOT NULL AS read
          FROM savor.messages WHERE account_id = ${account}
          ORDER BY created_at DESC, id LIMIT 50
        `;
        const [{ unread }] = await tx`
          SELECT count(*)::int AS unread FROM savor.messages WHERE account_id = ${account} AND read_at IS NULL
        `;
        return { unread, items };
      });
    },
    markMessagesRead(account) {
      return scoped(account, async (tx) => {
        await tx`UPDATE savor.messages SET read_at = now() WHERE account_id = ${account} AND read_at IS NULL`;
      });
    },
    chapter(account, id) {
      return scoped(account, async (tx) => {
        const [chapter] = await tx`
          SELECT c.pgn, c.revision::text FROM savor.chapters c
          JOIN savor.studies s ON s.id = c.study_id WHERE c.id = ${id} AND s.owner_id = ${account}
        `;
        return chapter;
      });
    },
    saveChapter(account, id, { pgn, revision }) {
      return scoped(account, async (tx) => {
        await lockLibrary(tx, account);
        const [existing] = await tx`
          SELECT c.pgn, c.revision::text FROM savor.chapters c
          JOIN savor.studies s ON s.id = c.study_id WHERE c.id = ${id} AND s.owner_id = ${account}
        `;
        if (!existing) return { status: 404 };
        if (existing.pgn === pgn) return { status: 200, body: { revision: existing.revision } };
        if (existing.revision !== revision) return { status: 409 };
        const growth = Buffer.byteLength(pgn) - Buffer.byteLength(existing.pgn);
        if (growth > 0) {
          const [{ bytes }] = await tx`
            SELECT coalesce(sum(octet_length(c.pgn)), 0) AS bytes FROM savor.chapters c
            JOIN savor.studies s ON s.id = c.study_id WHERE s.owner_id = ${account}
          `;
          if (Number(bytes) + growth > MAX_LIBRARY_BYTES) return { status: 413 };
        }
        const [updated] = await tx`
          UPDATE savor.chapters c SET pgn = ${pgn}, revision = c.revision + 1, updated_at = now()
          FROM savor.studies s WHERE s.id = c.study_id AND s.owner_id = ${account}
            AND c.id = ${id} AND c.revision = ${revision} RETURNING c.revision::text
        `;
        return updated ? { status: 200, body: updated } : { status: 409 };
      });
    },
    saveCatalog(account, { revision, studies, deleted = [] }) {
      return scoped(account, async (tx) => {
        await lockLibrary(tx, account);
        const [version] = await tx`SELECT revision::text FROM savor.library_revisions WHERE owner_id = ${account}`;
        const existingStudies = await tx`SELECT id, name FROM savor.studies WHERE owner_id = ${account}`;
        const existingChapters = await tx`
          SELECT c.id, c.study_id, c.name, c.ordinal, c.revision::text, octet_length(c.pgn) AS bytes
          FROM savor.chapters c JOIN savor.studies s ON s.id = c.study_id WHERE s.owner_id = ${account}
        `;
        const knownStudies = new Map(existingStudies.map((study) => [study.id, study]));
        const knownChapters = new Map(existingChapters.map((chapter) => [chapter.id, chapter]));
        const nextStudies = new Set(studies.map((study) => study.id));
        const nextChapters = new Set(studies.flatMap((study) => study.chapters.map((chapter) => chapter.id)));
        const currentRevision = version?.revision ?? '0';
        if (currentRevision !== revision) {
          const sameCatalog = existingStudies.length === studies.length && existingChapters.length === nextChapters.size &&
            studies.every((study) => knownStudies.get(study.id)?.name === study.name &&
              study.chapters.every((chapter, index) => {
                const old = knownChapters.get(chapter.id);
                return old?.study_id === study.id && old.name === chapter.name && old.ordinal === index + 1;
              }));
          if (!sameCatalog) return { status: 409 };
          for (const { id, pgn } of studies.flatMap((study) => study.chapters)) {
            if (pgn === undefined) continue;
            const [saved] = await tx`
              SELECT c.pgn FROM savor.chapters c JOIN savor.studies s ON s.id = c.study_id
              WHERE c.id = ${id} AND s.owner_id = ${account}
            `;
            if (saved?.pgn !== pgn) return { status: 409 };
          }
          return { status: 200, body: { revision: currentRevision } };
        }
        const removals = existingChapters.filter((chapter) => !nextChapters.has(chapter.id));
        const expectedRemovals = new Map(deleted.map((chapter) => [chapter.id, chapter.revision]));
        if (removals.some((chapter) => expectedRemovals.get(chapter.id) !== chapter.revision)) return { status: 409 };
        let growth = -removals.reduce((sum, chapter) => sum + chapter.bytes, 0);
        for (const study of studies) {
          for (const chapter of study.chapters) {
            const original = knownChapters.get(chapter.id);
            if (original ? original.study_id !== study.id : !chapter.pgn) return { status: 400 };
            if (!original) growth += Buffer.byteLength(chapter.pgn);
          }
        }
        const currentBytes = existingChapters.reduce((sum, chapter) => sum + chapter.bytes, 0);
        if (growth > 0 && currentBytes + growth > MAX_LIBRARY_BYTES) return { status: 413 };

        await tx`SET CONSTRAINTS ALL DEFERRED`;
        for (const chapter of existingChapters) {
          if (nextStudies.has(chapter.study_id) && !nextChapters.has(chapter.id)) {
            await tx`DELETE FROM savor.chapters c USING savor.studies s
              WHERE c.id = ${chapter.id} AND s.id = c.study_id AND s.owner_id = ${account}`;
          }
        }
        for (const study of existingStudies) {
          if (!nextStudies.has(study.id)) await tx`DELETE FROM savor.studies WHERE id = ${study.id} AND owner_id = ${account}`;
        }
        for (const study of studies) {
          const original = knownStudies.get(study.id);
          if (!original) {
            await tx`INSERT INTO savor.studies (id, owner_id, name) VALUES (${study.id}, ${account}, ${study.name})`;
          } else if (original.name !== study.name) {
            await tx`UPDATE savor.studies SET name = ${study.name} WHERE id = ${study.id} AND owner_id = ${account}`;
          }
          for (const [index, chapter] of study.chapters.entries()) {
            const ordinal = index + 1;
            const old = knownChapters.get(chapter.id);
            if (!old) {
              await tx`
                INSERT INTO savor.chapters (id, study_id, ordinal, name, pgn, progress)
                VALUES (${chapter.id}, ${study.id}, ${ordinal}, ${chapter.name}, ${chapter.pgn}, '{}'::jsonb)
              `;
            } else if (old.name !== chapter.name || old.ordinal !== ordinal) {
              await tx`UPDATE savor.chapters c SET name = ${chapter.name}, ordinal = ${ordinal}
                FROM savor.studies s WHERE c.id = ${chapter.id} AND s.id = c.study_id AND s.owner_id = ${account}`;
            }
          }
        }
        const [updated] = await tx`
          INSERT INTO savor.library_revisions (owner_id, revision) VALUES (${account}, 1)
          ON CONFLICT (owner_id) DO UPDATE SET revision = savor.library_revisions.revision + 1
          RETURNING revision::text
        `;
        return { status: 200, body: updated };
      }).catch((error) => {
        if (error.code === '23505') return { status: 409 };
        throw error;
      });
    },
  };
}
