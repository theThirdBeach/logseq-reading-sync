-- KOReader sidecar metadata fixture (safe recursive-descent Lua table)
return {
    ["doc_path"] = "/mnt/books/Meditations.epub",
    ["partial_md5_checksum"] = "c0ffee1234567890",
    ["doc_props"] = {
        ["title"] = "Meditations",
        ["authors"] = "Aurelius, Marcus",
        ["identifiers"] = "isbn:0140449337",
        ["publisher"] = "Penguin Classics",
    },
    ["percent_finished"] = 0.58,
    ["annotations"] = {
        [1] = {
            ["chapter"] = "Book II",
            ["color"] = "yellow",
            ["datetime"] = "2025-01-12 08:15:00",
            ["drawer"] = "lighten",
            ["pageno"] = 14,
            ["pos0"] = "/body/DocFragment[3]/body/p[4]/text().0",
            ["text"] = [=[
Waste no more time arguing about what a good person should be.
Be one.]=],
            ["note"] = "Action over endless debate.",
        },
        [2] = {
            ["chapter"] = "Book IV",
            ["color"] = "green",
            ["datetime"] = "2025-01-13 19:40:22",
            ["drawer"] = "lighten",
            ["pageno"] = 47,
            ["pos0"] = "/body/DocFragment[5]/body/p[9]/text().0",
            ["text"] = [[The happiness of your life depends upon the quality of your thoughts.]],
        },
    },
    ["bookmarks"] = {
        [1] = {
            ["chapter"] = "Book VIII",
            ["datetime"] = "2025-01-14 21:00:00",
            ["page"] = 112,
            ["notes"] = "Pick up here tomorrow evening.",
        },
    },
}
