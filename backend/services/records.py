import copy
import hashlib
from uuid import UUID

from sqlalchemy import and_, delete, func, select, update

from core.errors import APIError, fail
from models import (
    Attachment,
    BBTalk,
    Comment,
    SubmissionReceipt,
    Tag,
    User,
)


def attachment_ids(items):
    values = set()
    for item in items or []:
        if isinstance(item, dict):
            try:
                values.add(str(UUID(str(item.get('uid') or item.get('id')))))
            except (ValueError, TypeError, AttributeError):
                pass
    return values


def sync_visibility(db, user_id, affected):
    if not affected:
        return
    public = set()
    for items in db.scalars(
        select(BBTalk.attachments).where(BBTalk.user_id == user_id, BBTalk.visibility == 'public')
    ):
        public.update(attachment_ids(items))
    for file in db.scalars(
        select(Attachment).where(Attachment.id.in_(affected), Attachment.owner_id == str(user_id))
    ):
        file.is_public = file.id in public


def tag_data(tag, count=None):
    result = {
        key: getattr(tag, key)
        for key in ('uid', 'name', 'color', 'sort_order', 'create_time', 'update_time')
    }
    if count is not None:
        result['bbtalk_count'] = count
    return result


def record_data(db, records, *, public=False):
    if not records:
        return []
    ids = set().union(*(attachment_ids(record.attachments) for record in records))
    files = (
        {file.id: file for file in db.scalars(select(Attachment).where(Attachment.id.in_(ids)))}
        if ids
        else {}
    )
    record_ids = [record.id for record in records]
    summaries = comment_summaries(db, record_ids, include_preview=True)
    result = []
    for record in records:
        context = record.context
        if public and isinstance(context, dict):
            context = copy.deepcopy(context)
            context.pop('device', None)
            context.pop('location', None)
        data = {
            key: getattr(record, key)
            for key in (
                'uid',
                'content',
                'visibility',
                'is_pinned',
                'create_time',
                'update_time',
            )
        }
        data['context'] = context
        data.update(
            user=record.user_id,
            tags=[tag_data(tag) for tag in record.tags],
            comment_count=summaries[record.id]['count'],
            comments_revision=summaries[record.id]['revision'],
            comment_preview=summaries[record.id]['preview'],
        )
        attachments = []
        for item in record.attachments or []:
            refs = attachment_ids([item])
            file = files.get(next(iter(refs))) if refs else None
            if file and file.owner_id == str(record.user_id):
                kind = file.mime_type.split('/')[0]
                attachments.append(
                    {
                        'uid': file.id,
                        'url': f'/api/v1/attachments/files/{file.id}/preview',
                        'type': kind if kind in ('image', 'audio', 'video') else 'file',
                        'filename': file.original_name,
                        'mime_type': file.mime_type,
                        'file_size': file.size,
                        'is_public': file.is_public,
                    }
                )
            else:
                attachments.append(item)
        data['attachments'] = attachments
        result.append(data)
    return result


def owned_record(db, user, uid, lock=False):
    query = select(BBTalk).where(BBTalk.uid == uid, BBTalk.user_id == user.id)
    record = db.scalar(query.with_for_update() if lock else query)
    if not record:
        raise APIError(404, {'detail': '未找到。'})
    return record


def set_tags(db, record, names):
    tags = []
    names = (names or '').split(',') if isinstance(names, str) or names is None else names
    for name in dict.fromkeys(name.strip() for name in names):
        if not name:
            continue
        if len(name) > 50:
            fail(400, '标签名称不能超过 50 个字符')
        tag = db.scalar(select(Tag).where(Tag.user_id == record.user_id, Tag.name == name))
        if not tag:
            tag = Tag(user_id=record.user_id, name=name)
            db.add(tag)
            db.flush()
        tags.append(tag)
    record.tags = tags


def validate_attachments(db, user, items):
    ids = attachment_ids(items)
    if ids and db.scalar(
        select(Attachment.id)
        .where(Attachment.id.in_(ids), Attachment.owner_id != str(user.id))
        .limit(1)
    ):
        raise APIError(400, {'attachments': ['不能引用其他用户的附件']})


def get_tag(db, user, uid):
    tag = db.scalar(select(Tag).where(Tag.user_id == user.id, Tag.uid == uid))
    if not tag:
        raise APIError(404, {'detail': '未找到。'})
    return tag


def remove_record(db, record):
    affected = attachment_ids(record.attachments)
    db.execute(
        update(SubmissionReceipt)
        .where(SubmissionReceipt.record_id == record.id)
        .values(record_id=None)
    )
    db.execute(delete(Comment).where(Comment.bbtalk_id == record.id))
    record.tags = []
    db.delete(record)
    db.flush()
    sync_visibility(db, record.user_id, affected)


def comment_summaries(db, record_ids, include_preview=False):
    """Hash stable identities, including deleted/replaced rows, in one batched read.

    Only metadata is read for comments outside the preview. Unlike count/max(id),
    the digest changes when SQLite reuses an id or a non-final comment is removed.
    """
    digests = {record_id: hashlib.sha256() for record_id in record_ids}
    counts = dict.fromkeys(record_ids, 0)
    query = select(
        Comment.bbtalk_id,
        Comment.uid,
        Comment.create_time,
        Comment.update_time,
        Comment.id,
    ).where(Comment.bbtalk_id.in_(record_ids))
    if include_preview:
        ranked = query.add_columns(
            func.row_number()
            .over(
                partition_by=Comment.bbtalk_id,
                order_by=(Comment.create_time, Comment.id),
            )
            .label('position')
        ).subquery()
        # Retain every comment's lightweight metadata, but load bodies/authors
        # for at most three rows per record in the same database round trip.
        query = (
            select(
                ranked.c.bbtalk_id,
                ranked.c.uid,
                ranked.c.create_time,
                ranked.c.update_time,
                ranked.c.id,
                Comment,
                User,
            )
            .outerjoin(Comment, and_(Comment.id == ranked.c.id, ranked.c.position <= 3))
            .outerjoin(User, User.id == Comment.user_id)
            .order_by(ranked.c.bbtalk_id, ranked.c.create_time, ranked.c.id)
        )
    else:
        query = query.order_by(Comment.bbtalk_id, Comment.create_time, Comment.id)
    previews = {record_id: [] for record_id in record_ids}
    for row in db.execute(query.execution_options(yield_per=1000)):
        record_id, uid, created, updated = row[:4]
        counts[record_id] += 1
        digests[record_id].update(f'{uid}:{created.isoformat()}:{updated.isoformat()}\n'.encode())
        if include_preview and row[5] is not None:
            previews[record_id].append(comment_data(db, row[5], row[6]))
    return {
        record_id: {
            'count': counts[record_id],
            'revision': digest.hexdigest(),
            **({'preview': previews[record_id]} if include_preview else {}),
        }
        for record_id, digest in digests.items()
    }


def comment_data(db, comment, user=None):
    user = user if user is not None else db.get(User, comment.user_id)
    return {
        **{key: getattr(comment, key) for key in ('uid', 'content', 'create_time', 'update_time')},
        'user': user.id,
        'bbtalk': comment.bbtalk_id,
        'user_display_name': user.display_name,
        'user_avatar': user.avatar,
        'user_username': user.username,
    }
